# Supabase Multiplayer & Hosting Setup (2 Minutes)

Operation Schlossallee works **both** locally (`uv run rl-studio` with PyTorch + live AnkiConnect) **and** as a hosted web app for your whole Slopoly team.

## 1. Create a Free Supabase Project
1. Go to [supabase.com](https://supabase.com) and create a free project.
2. Open **SQL Editor → New Query**, paste the contents of `supabase/schema.sql`, and click **Run**.
3. Go to **Authentication → Providers → Email** and optionally disable *"Confirm email"* so teammates can sign up and jump straight in.
4. Go to **Project Settings → API** and copy your **Project URL** and **anon public key**.

## 2. Connect the App
Either:
- Create a `.env` file in the repository root (it is gitignored):
  ```env
  SUPABASE_URL=https://YOUR_PROJECT.supabase.co
  SUPABASE_ANON_KEY=YOUR_ANON_KEY
  ```
- **Or** click **Sign In / Friends** in the top bar of the web app and paste the URL + anon key right in the browser!

## 3. Share with Your Team (Two Options)
- **Hosted URL (zero setup for friends):** Deploy this folder to [Railway](https://railway.app) or [Render](https://render.com) using the included `Dockerfile`, setting `SUPABASE_URL` and `SUPABASE_ANON_KEY` as environment variables. Friends just open the URL, pick a Kubo mascot color, add each other by `@username`, and see everyone's progress live on the path!
- **Local + Cloud Sync (you, with live AnkiConnect):** Run `uv run rl-studio` on your Mac with the same `.env`. Your progress, XP, and friends sync to the exact same Supabase DB while keeping live `localhost:8765` AnkiConnect sync.
