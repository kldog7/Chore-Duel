#!/usr/bin/env bash
# Sets up or updates the Supabase project, then hands the app's address and the
# signing key to the next build steps. Safe to run again at any time.
set -euo pipefail
: "${SUPABASE_ACCESS_TOKEN:?}" "${SUPABASE_PROJECT_REF:?}" "${GITHUB_ENV:?}" "${RUNNER_TEMP:?}"
[[ $SUPABASE_PROJECT_REF =~ ^[a-z0-9]{20}$ ]] || { echo "::error::SUPABASE_PROJECT_REF should be the 20 letter project ID, not a web address."; exit 1; }

api() { # method, path, [json body]
  curl --fail-with-body -sS -X "$1" "https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/$2" \
    -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H "Content-Type: application/json" ${3:+-d "$3"}
}
sql() { api POST database/query "$(jq -n --arg q "$1" '{query: $q}')"; }
supabase() { npx --yes supabase@3.8.0 "$@"; }

echo "Database"
supabase db push --remote="$SUPABASE_PROJECT_REF" --yes
echo "Sign-in"
api PATCH config/auth '{"external_anonymous_users_enabled": true}' > /dev/null
echo "AI referee"
printf 'GEMINI_API_KEY=%s\nANTHROPIC_API_KEY=%s\n' "${GEMINI_API_KEY:-}" "${ANTHROPIC_API_KEY:-}" | grep '=.' > "$RUNNER_TEMP/function.env" \
  || { echo "::error::Add GEMINI_API_KEY as a repository secret."; exit 1; }
supabase secrets set --remote="$SUPABASE_PROJECT_REF" --env-file "$RUNNER_TEMP/function.env" --yes
# A key removed from GitHub should stop being used, and stop costing money, here too.
for name in GEMINI_API_KEY ANTHROPIC_API_KEY; do
  [[ -n ${!name:-} ]] || supabase secrets unset "$name" --remote="$SUPABASE_PROJECT_REF" --yes || true
done
supabase functions deploy score --remote="$SUPABASE_PROJECT_REF" --use-api --yes

echo "App address"
key=$(api GET api-keys | jq -r '([.[] | select(.type == "publishable")] + [.[] | select(.name == "anon")])[0].api_key // empty')
[[ -n $key ]] || { echo "::error::No publishable API key found in the Supabase project."; exit 1; }

# Both Firebase files are needed. Without them the app falls back to looking every 15 minutes.
echo "Instant alerts"
if [[ -n ${GOOGLE_SERVICES_JSON:-} && -n ${FCM_SERVICE_ACCOUNT:-} ]]; then
  jq -e '[.client[].client_info.android_client_info.package_name] | index("au.choreduel.app") != null' <<< "$GOOGLE_SERVICES_JSON" > /dev/null \
    || { echo "::error::GOOGLE_SERVICES_JSON should be the whole google-services.json file for au.choreduel.app."; exit 1; }
  jq -e '.private_key and .client_email and .project_id' <<< "$FCM_SERVICE_ACCOUNT" > /dev/null \
    || { echo "::error::FCM_SERVICE_ACCOUNT should be the whole private key file from Firebase."; exit 1; }
  [[ $(jq -r .project_info.project_id <<< "$GOOGLE_SERVICES_JSON") == $(jq -r .project_id <<< "$FCM_SERVICE_ACCOUNT") ]] \
    || { echo "::error::The two Firebase files come from different projects."; exit 1; }
  printf 'FCM_SERVICE_ACCOUNT_B64=%s\nAPP_KEY=%s\n' "$(base64 -w0 <<< "$FCM_SERVICE_ACCOUNT")" "$key" > "$RUNNER_TEMP/push.env"
  supabase secrets set --remote="$SUPABASE_PROJECT_REF" --env-file "$RUNNER_TEMP/push.env" --yes
  supabase functions deploy push --remote="$SUPABASE_PROJECT_REF" --use-api --yes
  sql "update duel.config set push_url = 'https://$SUPABASE_PROJECT_REF.supabase.co/functions/v1/push'" > /dev/null
  printf '%s' "$GOOGLE_SERVICES_JSON" > android/app/google-services.json
else
  echo "::notice::Firebase isn't set up, so alerts are checked every 15 minutes. See SETUP.md."
  sql "update duel.config set push_url = null" > /dev/null
fi

# Android only installs an update signed with the same key as the app it replaces.
# The key is made once and kept in a private database table.
echo "Signing key"
stored=$(sql "select value from duel.build_secrets where key = 'keystore'" | jq -r '.[0].value // empty')
if [[ -z $stored ]]; then
  pass=$(openssl rand -hex 24); echo "::add-mask::$pass"
  keytool -genkeypair -keystore "$RUNNER_TEMP/new.jks" -storetype PKCS12 -alias choreduel -keyalg RSA -keysize 3072 \
    -validity 20000 -dname "CN=Chore Duel" -storepass "$pass" -keypass "$pass" 2> /dev/null
  sql "insert into duel.build_secrets values ('keystore', '$pass:$(base64 -w0 "$RUNNER_TEMP/new.jks")') on conflict do nothing" > /dev/null
  stored=$(sql "select value from duel.build_secrets where key = 'keystore'" | jq -r '.[0].value')
fi
pass=${stored%%:*}; echo "::add-mask::$pass"
base64 -d <<< "${stored#*:}" > "$RUNNER_TEMP/release.jks"

{
  echo "VITE_SUPABASE_URL=https://$SUPABASE_PROJECT_REF.supabase.co"
  echo "VITE_SUPABASE_KEY=$key"
  echo "KEYSTORE_FILE=$RUNNER_TEMP/release.jks"
  echo "KEYSTORE_PASSWORD=$pass"
} >> "$GITHUB_ENV"
