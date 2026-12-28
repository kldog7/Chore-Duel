# Set up Chore Duel

You do this once, on a computer. You'll collect three values and paste them into GitHub, which does the rest. Never paste them into a chat or a file in this repo, because the repo is public.

## 1. Supabase (stores the scores, free)

1. Sign up at [supabase.com/dashboard](https://supabase.com/dashboard) and create a new project on the Free plan. Choose the Sydney region. You won't need the database password again.
2. Open the project's **Settings > General** and copy the **Project ID**, which is 20 letters.
3. Open [Access Tokens](https://supabase.com/dashboard/account/tokens) and create a token with full access. Copy it now, because it's shown once.

A full access token can change every project in that Supabase account. If you use Supabase for anything else, make a separate account for this.

## 2. Gemini (scores the chores, free)

1. Sign in at [Google AI Studio](https://aistudio.google.com/apikey) with a Google account.
2. Create an API key and copy it. Leave billing off, so it can never charge you.

On the free tier, Google can use what you type to improve its products, so keep private details out of chore descriptions.

## 3. GitHub

Open this repo's [Actions secrets](https://github.com/kldog7/Chore-Duel/settings/secrets/actions) and add three repository secrets with exactly these names:

| Name | Value |
|---|---|
| `SUPABASE_PROJECT_REF` | the Project ID |
| `SUPABASE_ACCESS_TOKEN` | the access token |
| `GEMINI_API_KEY` | the Gemini API key |

Then open [Build and release](https://github.com/kldog7/Chore-Duel/actions/workflows/release.yml), press **Run workflow**, and wait for the green tick.

## 4. Both phones

1. Open the [latest release](https://github.com/kldog7/Chore-Duel/releases/latest) and tap `chore-duel.apk`. Android will ask you to allow installs from your browser.
2. The first person taps **Start a household**. Do this straight away: the server accepts only one household, and the first one takes it.
3. In **Settings**, tap **Share app and code** to send it to the second person, who taps **Join with a code**.

## Good to know

- **Updates:** install the newer APK over the old one. Don't uninstall first.
- **New phone or reinstall:** tap **Join with a code**, enter your household code, then pick your name.
- **Quiet spells:** Supabase pauses free projects after about a week with little activity. It emails you first, and you can restore the project from its dashboard.
- **Don't delete the Supabase project.** It holds your history and the key that lets new versions install over old ones.
- **AI limit:** the server stops at 60 scorings a day, and Google's free tier has its own limits. You can always enter points yourself.
- **Using Claude instead:** add a secret named `ANTHROPIC_API_KEY` and run the workflow again. That's paid per use. If both keys exist, Claude scores and Gemini covers when Claude can't. Deleting a key and running the workflow again turns that one off.
- **Alerts:** your phone checks for your partner's chores about every 15 minutes while the app is closed. Android can stretch that when the phone is idle or saving battery.
