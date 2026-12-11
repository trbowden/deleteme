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
- Shared logic used by both the website and functions lives in `supabase/functions/_shared/` as pure TypeScript.
