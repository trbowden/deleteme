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
- Built-in sign-in checks (Tim, 2026-12-12): sign-in checks never use Claude. The runner's toolbox
  (`runner/src/signin.ts`, run by `runner/src/builtin.ts`, `run_items.mode = 'builtin'`) finds the sign-in form with
  known moves (the best first, from `builtin_move_stats`), sends the password at most once, reads account pages by
  opening links only (never ones that could change something), and saves a working sign-in as the site's recipe for
  everyone (`recipes.action = 'sign_in_check'`, source `builtin`; checked by `_shared/signin-recipe.ts`). Sites it
  can't learn are shown once by a user ("Show BEraced once", mode `teach`): the runner records which buttons they
  press and which kind of box they type in, never what they type (source `taught`). Who may start checks is
  `app_settings.sign_in_checks` (Admin). Built-in checks don't count against the plan's monthly runs.
- Sign-in checks pause and skip (Tim, 2026-12-12): automatic checks never include bank, broker, finance or
  government sites (`isSensitiveSite`, `_shared/sensitive.ts`), nor email and Apple ID accounts (`isEmailProvider`, 2026-12-14); the user starts those from the account page. Each
  user can pause their round (`profiles.sign_in_checks_paused`, `check_pause`); with Claude runs Off in Admin the
  tick starts nothing and keeps the queue. Claude costs money: don't start or resume checks without Tim's go.
- Email accounts (`google_accounts` table, `provider` column): Google (Gmail API), Microsoft (Graph, secrets
  `MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET`, redirect `/oauth/microsoft`), Yahoo, AOL, iCloud and others by
  app password over read-only IMAP (`_shared/imap.ts`). Secrets live in `google_tokens` (`gmail:<id>` or `mail:<id>`).
- Other addresses in the password list (Tim, 2026-12-12): the Email accounts page adds every address the user's
  logins use as an email account (`google_accounts.source = 'found'`, `src/lib/addresses.ts`). All are listed; the
  plan's limit decides which BEraced uses (`email_account_in_plan()`: added by hand first, then found, oldest first),
  enforced in vault `import`, google `connect`/`connect_imap` and mail discovery, with an upgrade offer. One the user removes goes in `profiles.ignored_addresses` and isn't added again. Each shows the mailbox's own saved
  password (aal2, logged) when the list has its provider login, to help the user export that account's passwords.
- Updating the user's password manager (Tim, 2026-12-12): no password manager lets BEraced write to it, so
  `/password-manager` lists passwords the robot changed (download as a Chrome-format CSV, vault `manager_export`, aal2,
  logged) and closed or gone accounts to delete by hand, until the user marks each done (`accounts.manager_synced_at`).
- Robot success rate (Tim, 2026-12-13): targets are a definite answer on 70% of sign-in checks on sites that allow robots (no puzzle, not turned away; Tim, 2026-12-14) (signed in, password
  refused, no account, a code asked, or signs in through another company) and a known way to close for 80% of open accounts on working sites (Admin >
  Robot, `robot_report()`). The finder (`runner/src/find.ts`) is shared with the local test bench
  (`bun runner/probe/fixtures.ts`, synthetic sites, no network; `runner/probe/probe.ts` for real sites where the
  network allows). Every check also reads the site's public help and privacy pages for a way to close
  (`findClose`, links only) and `/.well-known/change-password`; what it finds is shared in `site_directory` (blanks only).
  The robot doesn't disguise itself or get around bot checks: a site that turns it away is reported as `blocked`.
  Only a sign-in form gets the user's email (`isSignInForm`: never a newsletter, sign-up or new-password box; a
  new-password page after the email means no account). A page left blank by a bot wall counts as `blocked`
  (`looksTurnedAway`). Checks start from the home page when the saved address is a sign-up, reset or one-time link
  (`signInStartUrl`). Each check keeps its moves (`sign_in_check.moves`) to show why a site failed (Tim, 2026-12-14).
- Clean slate UI (Tim, 2026-12-13): Today (`/dashboard`) shows "% cleaned up", at most 3 next steps, one group per
  account (`_shared/cleanup.ts`: fix now, close, tidy, gone) and the full list in a collapsed box; "Fix 5 today" (`/fix`)
  asks "Do you still use this?" (`accounts.in_use`) and guides closing (delete page, help page, request form or a
  privacy email the user sends) or a password change (strong password, `vault set_password` with `changed`, which
  sets `password_changed_at` for the password manager update). Dead sites clear in one click (`site_forget_all`).
  People-search opt-outs (`/people-search`, `src/lib/brokers.ts`, `broker_optouts`; California DROP for CA users), the
  weekly "3 things" email (jobs tick, `profiles.weekly_email`), and "How we protect you" (`/how-we-protect-you`, public
  `/security`): every line there must stay true.
- Shared logic used by both the website and functions lives in `supabase/functions/_shared/` as pure TypeScript.
- Plans (Tim, 2026-12-15): Free, Plus ($6, 3 email accounts), Pro ($15, 10), Max ($20/$200 a year, 100, everything in
  Pro; migration `20261215190000_plans_max.sql`). Stripe prices are made on first checkout (`planPrice`). The plans
  table groups rows into "Only BEraced" (`features.only_beraced`, from the comparison with ten privacy services) and
  "Also in other privacy services"; features not built yet have `listed = false` and stay off the plans table and the
  Features page. Every listed line must describe what BEraced really does.
