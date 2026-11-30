# Amazon Work Tracker — GitHub Pages + Supabase

A standalone Arabic work-week tracker. The static website is hosted by GitHub Pages; private user data is stored in Supabase.

## Files
- `index.html` — the complete website.
- `supabase_setup.sql` — creates the database table and row-level security policies.
- `.nojekyll` — tells GitHub Pages not to run Jekyll processing.

## Part A — Create the free Supabase database

1. Create an account at https://supabase.com/ and create a project.
2. In the project dashboard, open **SQL Editor** → **New query**.
3. Open `supabase_setup.sql`, copy all its contents, paste into the SQL editor, and click **Run**.
4. Open **Project Settings → API Keys** (or the project's **Connect** dialog).
5. Copy the **Project URL** and the **Publishable key** (`sb_publishable_...`). A legacy `anon` key also works.
6. Never copy the `secret` key or legacy `service_role` key into the website. Those keys bypass Row Level Security.
7. Keep the project dashboard available; the URL and publishable key are entered into the website later.

## Part B — Publish with GitHub Pages (GitHub Free)

GitHub Pages on GitHub Free requires a **public repository**. The website source will therefore be public. This is okay for this design because the browser uses only the public/publishable Supabase key and the SQL enables Row Level Security (RLS). Each signed-in user can access only rows whose `user_id` matches their own account.

1. Sign in at https://github.com/.
2. Click **New repository**.
3. Repository name: `amazon-work-tracker`.
4. Choose **Public** (required for GitHub Pages on GitHub Free).
5. Create the repository.
6. In the repository, choose **Add file → Upload files**.
7. Upload `index.html`, `supabase_setup.sql`, and `.nojekyll` from this folder. You may also upload this README.
8. Click **Commit changes**.
9. Open the repository's **Settings → Pages**.
10. Under **Build and deployment**, choose **Deploy from a branch**.
11. Select branch **main** and folder **/(root)**, then click **Save**.
12. Wait for the Pages deployment to finish. Your address will look like:
    `https://YOUR-GITHUB-USERNAME.github.io/amazon-work-tracker/`

GitHub's official guide: https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site

## Part C — Connect the website to Supabase

1. Open your published GitHub Pages address.
2. In the first card, paste the **Project URL** and **Publishable key** copied in Part A.
3. Click **حفظ إعدادات الاتصال**.
4. Enter your email and choose a strong password, then click **إنشاء حساب**.
5. If Supabase asks you to confirm your email, open the confirmation email.
6. In Supabase, open **Authentication → URL Configuration**.
7. Set **Site URL** to your exact GitHub Pages address, for example:
   `https://YOUR-GITHUB-USERNAME.github.io/amazon-work-tracker/`
8. Add that same exact address under **Redirect URLs**, save, then return to the site and sign in.
9. To use the same data on another device, open the same website, enter the same Supabase URL and publishable key, and sign in with the same account.

## Existing weeks and backup — important

Before moving from the previous ChatGPT preview:
1. Open the previous tracker.
2. Click **تنزيل نسخة احتياطية كاملة** (or the previous version's backup/export button).
3. Keep the downloaded `.json` file somewhere safe.
4. Open the newly published website and connect it to Supabase.
5. Use **استعادة نسخة احتياطية من ملف** and select the JSON file.
6. Sign in first if you want the imported weeks to upload to Supabase immediately. If imported before login, the data remains in that browser and can be synced after login.
7. Check the week history and totals on the new site, then download a fresh backup.

The importer supports the earlier tracker backup format with a `weeks` object, including the version-2 backup from the previous build.

## What gets saved
- Work / off / WL state for each day.
- Number of people ahead in a WL queue.
- Daily pay rate and weekly expected pay.
- Historical weekly records.
- A local browser copy plus cloud copy after sign-in.

## Free plan and limitations
- GitHub Pages hosting is free for public repositories under GitHub Free.
- Supabase has a free tier with quotas. Free projects may be paused after a week of low activity; paused projects retain their data and can be restored. Check the current limits and status in your Supabase dashboard.
- Supabase Free does not provide the same automatic backups as paid plans. Keep using the website's JSON backup/export regularly and store a copy outside the browser.
- This setup targets zero cost, but free-tier limits and provider policies can change.

## Security
- The repository is public, so do not upload personal backups, passwords, email addresses, or database contents to GitHub.
- A Supabase publishable key is designed to be used in browser apps. It is not a password. Security depends on the RLS policies in `supabase_setup.sql`.
- Never put a Supabase secret key or `service_role` key in `index.html`, GitHub, or any browser code.
- Use a unique password for your tracker account.
