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
