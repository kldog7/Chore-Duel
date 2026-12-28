# Chore Duel

A weekly chore contest for two. Type what you did, AI scores it, and on the day you choose the winner breaks the seal on a random prize.

**Install:** open the [latest release](https://github.com/kldog7/Chore-Duel/releases/latest) on your Android phone and tap `chore-duel.apk`.
**First time only:** follow [SETUP.md](SETUP.md).

## How it plays

- "Did the dishes, bins and mowed" becomes three scored chores. Change anything before you log it.
- If you raise the AI's score, your partner sees it. Either of you can challenge the other's score once per chore.
- Make your own categories in Settings. The AI uses them too.
- Add at least three prizes and one is drawn and sealed for the week. A tie rolls it over to the next week.
- The server crowns the winner on time, even if nobody has the app open.

## How it's built

| Part | Where |
|---|---|
| App (Preact, packaged for Android with Capacitor) | `src/`, `android/` |
| Database and every game rule | `supabase/migrations/` |
| AI scoring, which keeps the AI key off the phones | `supabase/functions/score/` |
| Tests, server setup and APK release | `.github/workflows/release.yml`, `scripts/deploy.sh` |

Every push to `main` runs the tests, updates the server and publishes a new APK.

To run it on a computer you need Node 24 and an empty, throwaway Postgres database, because its contents are wiped:

```sh
npm ci
DATABASE_URL=postgres://postgres@localhost/chore_test npm test
DATABASE_URL=postgres://postgres@localhost/chore_test npm run test:server
VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_KEY=test npm run dev   # in another terminal
```
