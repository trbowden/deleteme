# BEraced

Clean up your online accounts. BEraced reads the password list you export from Google Password
Manager, checks every password for leaks and reuse, and helps you secure, strip or delete each
account: automatically for sites with a tested recipe that you approved, with guided steps for the
rest, or with a legal deletion letter. Runs at **beraced.com**.

## Stack

- React, Vite, TypeScript, shadcn/ui and TanStack Query (`src/`).
- Supabase project `deleteme`, separate from MPP's database:
  - Postgres with row-level security (`supabase/migrations/`, tests in `supabase/tests/`).
  - Auth with email confirmation and TOTP two-step sign-in.
  - Deno edge functions (`supabase/functions/`): `vault`, `billing`, `stripe-webhook`, `jobs`, `automation`, `google` and `admin` (people and subscriptions, admins only).
  - pg_cron calls `jobs` every 5 minutes.
- Shared pure TypeScript in `supabase/functions/_shared/` is used by both the functions and the website (`@shared/...`).
- Cloudflare Worker static assets for the site (`wrangler.jsonc`).
- A second Worker, `runner/`, drives Cloudflare Browser Run (headless Chrome) through Workflows for automated sign-ins.
  - Recipe runs replay saved steps. Claude-guided runs (`run_items.mode = 'claude'`) look at the page each turn and ask the `automation` function (`runner_ai_next`) for the next action; Claude is called only from there (`_shared/claude.ts`, checks in `_shared/browser-agent.ts`).
  - A Claude run is always watched: every irreversible click waits for the user's OK, passwords are typed by the runner (Claude never sees them) and only on the account's own domain. A successful run is saved as a new recipe version (`source = 'claude'`); it runs unattended only after a further watched success. Doubtful learned recipes are saved as drafts for review (Admin > Recipes).
  - Admin > Claude assistant: who may start Claude runs (`app_settings.ai_runs`: users, admins, off) and this month's runs and estimated cost.
- Services:
  - Stripe for subscriptions.
  - Resend for email.
  - Twilio for text messages.
  - Web Push for desktop notifications.
  - Pwned Passwords (free) and Have I Been Pwned (each user's own key).
  - Gmail API.

## Security model

- Saved passwords use AES-256-GCM with a per-user data key. That key is wrapped by `VAULT_MASTER_KEY`, a function secret.
  - The tables holding ciphertext (`credentials`, `user_secrets`, `google_tokens`) have no user policies. Only functions read them.
- Storing, showing or using a password needs two-step sign-in (aal2). Every reveal is logged in Activity.
- Leak checks send only the first 5 characters of a SHA-1 hash (k-anonymity). Reuse is found with keyed HMAC fingerprints.
- Automated deletion needs every one of these:
  - A per-site approval where the user types the site's name.
  - The Unattended feature turned on.
  - An active recipe that has succeeded with someone watching.
  - An approval that matches the recipe's current checksum, which a trigger computes. Changing a recipe's steps clears its last success.
  - The approval expires after 30 days.

## Development

```sh
bun install
cp .env.example .env.local   # fill in the project URL and publishable key
bun run dev
bun run test                 # unit tests for the shared modules
bun run lint && bun run build
sudo -u postgres bash scripts/test-migrations.sh   # migrations + SQL security tests (needs local Postgres)
```

`main` is production: every push deploys. Work on a branch and merge through a pull request once `Build check` passes.

## One-time setup (Tim)

Do these in order. Nothing secret goes in the repository or in chat.

### 1. Supabase project
1. Create the project `deleteme` (Free plan is fine to start). Note its project ref.
2. Authentication > URL Configuration:
   - Site URL: `https://beraced.com`
   - Redirect URLs: `https://beraced.com/**`, `https://www.beraced.com/**`, `https://deleteme.marketplatformpro.com/**` and `http://localhost:8080/**`
3. Authentication > Providers > Email: confirm email **on**.
   - Authentication > SMTP: use Resend's SMTP so confirmation emails come from your domain.
4. Authentication > Multi-Factor: TOTP **on**.
5. SQL editor, once. Use your project's URL. It isn't a secret.
   ```sql
   select vault.create_secret('https://<ref>.supabase.co', 'project_url');
   ```
6. After the first migration run, make yourself an admin:
   ```sql
   update profiles set is_admin = true where email = '<your email>';
   ```

### 2. GitHub repository settings (trbowden/deleteme)
- **Variables:**
  - `SUPABASE_PROJECT_REF`
  - `SUPABASE_PUBLISHABLE_KEY` (public)
  - `VAPID_PUBLIC_KEY` (public)
- **Secrets:**
  - `SUPABASE_ACCESS_TOKEN`
  - `SUPABASE_DB_PASSWORD`
  - `CLOUDFLARE_API_TOKEN` (Workers Scripts edit, Workers Routes edit, Browser Rendering edit, Workflows edit)
  - `CLOUDFLARE_ACCOUNT_ID`
- Deploy workflows skip themselves until `SUPABASE_PROJECT_REF` is set.

### 3. Edge function secrets (Supabase > Edge Functions > Secrets)

| Secret | What |
|---|---|
| `VAULT_MASTER_KEY` | 64 hex characters (`openssl rand -hex 32`). **Back it up offline: losing it makes every saved password unreadable.** |
| `APP_ORIGIN` | `https://beraced.com,https://www.beraced.com,https://deleteme.marketplatformpro.com` (first = links in emails; all = allowed callers) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe (test mode first) |
| `RESEND_API_KEY`, `NOTIFY_FROM` | e.g. `BEraced <notify@beraced.com>` |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | `npx web-push generate-vapid-keys`; subject `mailto:` an address you read |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Optional. Texts need BEraced's own A2P 10DLC campaign; MPP's campaign doesn't cover it |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OAUTH_STATE_SECRET` | Gmail connect (step 6); state secret = `openssl rand -hex 32` |
| `RUNNER_URL`, `RUNNER_SECRET` | Runner Worker URL, and a shared secret (`openssl rand -hex 32`) |
| `ANTHROPIC_API_KEY` | Claude for guided runs and "Show me how" guides (console.anthropic.com > API keys). Optional `CLAUDE_MODEL` (default `claude-opus-5-5`) and `CLAUDE_EFFORT` (default `medium`) |

### 4. Stripe
- Webhook endpoint `https://<ref>.supabase.co/functions/v1/stripe-webhook` with these events:
  - `checkout.session.completed`
  - `customer.subscription.created`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
  - `invoice.payment_failed`
- Customer portal: turn on cancel, switch plan off (plans change in the app), and update payment method.
- Products and prices are created on the first checkout (found by lookup key). Set prices on Admin > Plans first.

### 5. Cloudflare
- The site deploys as Worker `deleteme`.
  - Its custom domains `beraced.com`, `www.beraced.com` and the old `deleteme.marketplatformpro.com` are created by `wrangler deploy` (both zones are on Cloudflare).
- Internal names stay `deleteme` (repository, Workers, Supabase project, cron jobs, Stripe lookup keys) so nothing needs recreating.
- The runner deploys as Worker `deleteme-runner`. Set its secret once (type Secret, not Text: a Text variable is removed by the next deploy):
  - `RUNNER_SECRET`: the same value as the function secret.
  - `SUPABASE_FN_URL` is in `runner/wrangler.jsonc`.
- Browser Run on the Workers Paid plan ($5/month) includes 10 browser hours a month, then $0.09 an hour.
- The runner deploy (`deploy-runner.yml`) runs only when the repository variable `RUNNER_ENABLED` is `true`.

### 6. Gmail (optional feature)
1. Google Cloud: create an OAuth client (Web), with redirect URI `https://<ref>.supabase.co/functions/v1/google`.
2. Enable the Gmail API.
3. Scopes `gmail.readonly` and `gmail.compose` are *restricted*.
   - Up to 100 test users works without review.
   - Public launch needs Google's verification and a CASA security assessment.

## Plans
Free, Plus and Pro, with 21 switchable features, are seeded in `20261208170100_plans_seed.sql`.
Prices, limits and add-ons are edited on Admin > Plans.
