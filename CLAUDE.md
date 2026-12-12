# BEraced: working rules

Account clean-up service at beraced.com. Owner: Tim. See README.md for the stack and setup.

## The owner's rule

If there is any doubt about what to do, ask Tim before doing it. This covers scope, money, user data,
automated actions on other sites, and anything hard to undo.

## Rules

- `main` is production: every push deploys the site, functions, migrations and runner. Work on a branch and
  merge through a pull request once `Build check` passes. `Build check` runs on pull requests only (Actions minutes are limited).
- Schema changes go in a new file in `supabase/migrations/`, with SQL tests in `supabase/tests/`.
  Run `scripts/test-migrations.sh` before pushing.
- New tables aren't exposed to the Data API automatically: grant each one to `authenticated` (and `anon` only for
  public reference data) in its migration, like `20261208170300_api_grants.sql`.
- Security lives in the database (row-level security). Ciphertext tables have no user policies; only functions read them.
- Every edge function checks its caller with `requireUser` / `requireCron` from `_shared/auth.ts`.
  Anything that stores, shows or uses a password requires aal2.
- Never put secrets in code, commits or chat. Tim enters them in the Supabase, GitHub or Cloudflare dashboards.
- Never commit password exports (`*.csv`) or real user data.
- Automated deletion only with a typed per-site approval, an active recipe that has succeeded with someone
  watching, and a matching recipe checksum. BEraced never sends deletion letters itself; the user sends them.
- Claude-guided runs (sites without a working recipe) are always watched: every irreversible click waits for the
  user's OK, Claude never sees passwords, and it may only open the account's own domain.
- Exception (Tim, 2026-12-11): a sign-in check (`sign_in_check` run) may run unwatched. It signs in, looks through the
  settings and reports what BEraced can do (`accounts.sign_in_check`); clicks that delete, save or change anything are
  refused. When the site check found the old address now sends visitors to a new one, runs use that new domain
  (`workDomain()`, `app_settings.follow_moved_sites`). Who may start them is
  `app_settings.ai_runs` (Admin). Claude is called only from edge functions (`_shared/claude.ts`).
- Sign-in checks pause and skip (Tim, 2026-12-12): automatic checks never include bank, broker, finance or
  government sites (`isSensitiveSite`, `_shared/sensitive.ts`); the user starts those from the account page. Each
  user can pause their round (`profiles.sign_in_checks_paused`, `check_pause`); with Claude runs Off in Admin the
  tick starts nothing and keeps the queue. Claude costs money: don't start or resume checks without Tim's go.
- Email accounts (`google_accounts` table, `provider` column): Google (Gmail API), Microsoft (Graph, secrets
  `MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET`, redirect `/oauth/microsoft`), Yahoo, AOL, iCloud and others by
  app password over read-only IMAP (`_shared/imap.ts`). Secrets live in `google_tokens` (`gmail:<id>` or `mail:<id>`).
- Shared logic used by both the website and functions lives in `supabase/functions/_shared/` as pure TypeScript.
