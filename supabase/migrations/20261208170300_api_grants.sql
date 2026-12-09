-- Explicit Data API grants. New Supabase projects no longer grant anon/authenticated access to new
-- tables automatically ("Automatically expose new tables" off), so every table the website reads is
-- granted here. Row-level security still decides which rows each user sees.
-- Every new table needs its own grants in its migration (see CLAUDE.md).

grant usage on schema public to anon, authenticated, service_role;

-- Service role (edge functions): everything.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- Signed-in users: their own rows, through RLS.
grant select, insert, update, delete on
  public.profiles, public.user_feature_prefs, public.google_accounts, public.recipe_votes, public.accounts,
  public.account_sources, public.schedules, public.privacy_requests, public.push_subscriptions
  to authenticated;
grant select, update on public.approvals, public.notifications to authenticated;
grant select on
  public.subscriptions, public.account_events, public.email_breaches, public.runs, public.run_items
  to authenticated;
-- Reference data; admins edit it (RLS: is_admin() with two-step sign-in).
grant select, insert, update, delete on
  public.plans, public.features, public.plan_features, public.site_directory, public.recipes, public.location_notices
  to authenticated;
grant select on public.my_entitlements, public.my_usage, public.my_accounts, public.recipe_vote_counts to authenticated;

-- Visitors who aren't signed in: the pricing table and the public site directory.
grant select on public.plans, public.features, public.plan_features, public.site_directory to anon;

-- Ciphertext stays out of reach of every client role.
revoke all on public.user_secrets, public.credentials, public.google_tokens from anon, authenticated;
