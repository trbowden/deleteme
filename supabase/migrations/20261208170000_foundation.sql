-- DeleteMe foundation: users, plans and feature tiers, subscriptions, Google accounts,
-- account inventory, vault, schedules, runs, approvals, privacy requests, notifications.
--
-- Security model
--   * Every user-owned table has row-level security keyed on auth.uid().
--   * Secrets (wrapped data keys, password ciphertext, HIBP key, Gmail tokens) live in
--     tables with RLS on and NO policies: only the service role (edge functions) reads them.
--   * Plans, features and the site directory are readable by everyone, writable by admins.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- helpers
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- profiles
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  country text,                       -- ISO 3166-1 alpha-2, asked at sign-up
  region text,                        -- state or province code (US: 'MD', 'CA', ...)
  location_notices_seen_at timestamptz,
  timezone text not null default 'America/New_York',
  is_admin boolean not null default false,
  -- notifications: desktop (browser push) and email on by default, text optional
  notify_push boolean not null default true,
  notify_email boolean not null default true,
  notify_sms boolean not null default false,
  phone text,
  sms_opt_in_at timestamptz,
  -- Have I Been Pwned breach-by-email: user's own key (stored in user_secrets)
  hibp_enabled boolean not null default false,
  terms_accepted_at timestamptz,
  terms_version text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_sms_needs_consent check (not notify_sms or (phone is not null and sms_opt_in_at is not null))
);
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
     and coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
$$;

-- Users may edit their own profile but never make themselves admin.
create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' and not public.is_admin() then
    if tg_op = 'UPDATE' then
      new.is_admin := old.is_admin;
      new.email := old.email;
    else
      new.is_admin := false;
    end if;
  end if;
  return new;
end $$;
create trigger profiles_guard before insert or update on public.profiles
  for each row execute function public.profiles_guard();

alter table public.profiles enable row level security;
create policy profiles_self_read on public.profiles for select using (id = auth.uid() or public.is_admin());
create policy profiles_self_update on public.profiles for update using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- ---------------------------------------------------------------- plans and features
create table public.plans (
  id text primary key,                -- 'free', 'plus', 'pro'
  name text not null,
  description text,
  price_month_cents integer not null default 0,
  price_year_cents integer not null default 0,
  trial_days integer not null default 0,
  sort integer not null default 0,
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table public.features (
  key text primary key,
  name text not null,
  description text not null,
  category text not null,             -- 'core', 'automation', 'monitoring', 'extras'
  optional boolean not null default true,   -- users can switch optional features off
  sort integer not null default 0
);

-- Which plan includes which feature, with an optional numeric limit
-- (e.g. google_accounts = 3, automation_runs = 30 per month).
create table public.plan_features (
  plan_id text not null references public.plans(id) on delete cascade,
  feature_key text not null references public.features(key) on delete cascade,
  enabled boolean not null default true,
  limit_value integer,                -- null = unlimited
  addon_price_month_cents integer,    -- set when the feature is a paid add-on on this plan
  primary key (plan_id, feature_key)
);

alter table public.plans enable row level security;
alter table public.features enable row level security;
alter table public.plan_features enable row level security;
create policy plans_read on public.plans for select using (true);
create policy features_read on public.features for select using (true);
create policy plan_features_read on public.plan_features for select using (true);
create policy plans_admin on public.plans for all using (public.is_admin()) with check (public.is_admin());
create policy features_admin on public.features for all using (public.is_admin()) with check (public.is_admin());
create policy plan_features_admin on public.plan_features for all using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------- subscriptions (written by Stripe webhook only)
create table public.subscriptions (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  plan_id text not null references public.plans(id) default 'free',
  status text not null default 'active',     -- Stripe status, or 'active' for free
  billing_interval text,                       -- 'month' | 'year'
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  trial_end timestamptz,
  addons text[] not null default '{}',         -- feature keys bought as add-ons
  updated_at timestamptz not null default now()
);
alter table public.subscriptions enable row level security;
create policy subscriptions_self_read on public.subscriptions for select using (user_id = auth.uid() or public.is_admin());

-- The user's switches for optional features (absent = on, if the plan includes it).
create table public.user_feature_prefs (
  user_id uuid not null references public.profiles(id) on delete cascade,
  feature_key text not null references public.features(key) on delete cascade,
  enabled boolean not null,
  primary key (user_id, feature_key)
);
alter table public.user_feature_prefs enable row level security;
create policy ufp_self on public.user_feature_prefs for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Effective plan: paid plans count only while Stripe says active or trialing.
create or replace function public.effective_plan(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select case when s.status in ('active', 'trialing') then s.plan_id else 'free' end
       from public.subscriptions s where s.user_id = p_user),
    'free')
$$;

-- Feature entitlement for a user: included in their plan (or bought as add-on) and not switched off.
create or replace function public.has_feature(p_user uuid, p_feature text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select (pf.enabled or p_feature = any(coalesce(s.addons, '{}')))
           and coalesce((select enabled from public.user_feature_prefs u
                          where u.user_id = p_user and u.feature_key = p_feature), true)
      from public.plan_features pf
      left join public.subscriptions s on s.user_id = p_user
     where pf.plan_id = public.effective_plan(p_user) and pf.feature_key = p_feature
  ), false)
$$;

create or replace function public.feature_limit(p_user uuid, p_feature text) returns integer
language sql stable security definer set search_path = public as $$
  select pf.limit_value from public.plan_features pf
   where pf.plan_id = public.effective_plan(p_user) and pf.feature_key = p_feature
$$;

-- One view the app reads to know what the signed-in user may do.
create or replace view public.my_entitlements with (security_invoker = true) as
  select f.key as feature_key, f.name, f.description, f.category, f.optional,
         public.effective_plan(auth.uid()) as plan_id,
         coalesce(pf.enabled, false) as in_plan,
         pf.limit_value,
         pf.addon_price_month_cents,
         coalesce(f.key = any(s.addons), false) as addon_owned,
         coalesce(u.enabled, true) as switched_on,
         public.has_feature(auth.uid(), f.key) as active
    from public.features f
    left join public.plan_features pf on pf.feature_key = f.key and pf.plan_id = public.effective_plan(auth.uid())
    left join public.subscriptions s on s.user_id = auth.uid()
    left join public.user_feature_prefs u on u.user_id = auth.uid() and u.feature_key = f.key
   where auth.uid() is not null;

-- ---------------------------------------------------------------- new user
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, country, region, timezone, terms_accepted_at, terms_version)
  values (
    new.id, coalesce(new.email, ''),
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    nullif(upper(new.raw_user_meta_data ->> 'country'), ''),
    nullif(upper(new.raw_user_meta_data ->> 'region'), ''),
    coalesce(nullif(new.raw_user_meta_data ->> 'timezone', ''), 'America/New_York'),
    case when new.raw_user_meta_data ->> 'terms_version' is not null then now() end,
    new.raw_user_meta_data ->> 'terms_version')
  on conflict (id) do nothing;
  insert into public.subscriptions (user_id, plan_id) values (new.id, 'free') on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- secrets (service role only)
-- Per-user data key, wrapped (AES-256-GCM) by the master key held in function secrets.
create table public.user_secrets (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  wrapped_data_key text not null,     -- base64(iv || ciphertext)
  key_version integer not null default 1,
  hibp_key_ciphertext text,           -- user's HIBP API key, encrypted with their data key
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.user_secrets enable row level security;  -- no policies: service role only

-- ---------------------------------------------------------------- Google accounts
create table public.google_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null,
  color text not null default '#2563eb',
  email text,
  aliases text[] not null default '{}',
  gmail_connected_at timestamptz,
  gmail_last_scan_at timestamptz,
  last_import_at timestamptz,
  last_import_summary jsonb,
  -- answers to Google Security Checkup items (no API): 2sv, recovery phone, recovery email, third-party apps, devices
  security_checklist jsonb not null default '{}',
  security_checklist_at timestamptz,
  score integer,                      -- 0..100, computed by the scan job
  score_details jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, email)
);
create index on public.google_accounts (user_id);
create trigger google_accounts_touch before update on public.google_accounts
  for each row execute function public.touch_updated_at();
alter table public.google_accounts enable row level security;
create policy ga_self on public.google_accounts for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Plan limit on Google accounts.
create or replace function public.google_accounts_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim integer; n integer;
begin
  lim := public.feature_limit(new.user_id, 'google_accounts');
  select count(*) into n from public.google_accounts where user_id = new.user_id;
  if lim is not null and n >= lim then
    raise exception 'Your plan allows % Google account(s). Upgrade to add more.', lim using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger google_accounts_limit before insert on public.google_accounts
  for each row execute function public.google_accounts_limit();

-- Gmail OAuth tokens (service role only).
create table public.google_tokens (
  google_account_id uuid primary key references public.google_accounts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  refresh_token_ciphertext text not null,
  scopes text not null,
  updated_at timestamptz not null default now()
);
alter table public.google_tokens enable row level security;  -- no policies

-- ---------------------------------------------------------------- site directory and recipes (shared)
create table public.site_directory (
  domain text primary key,            -- registrable domain, lower case: 'dropbox.com'
  name text not null,
  delete_url text,
  privacy_url text,
  privacy_email text,
  difficulty text check (difficulty in ('easy', 'medium', 'hard', 'limited', 'impossible')),
  notes text,
  request_email_subject text,         -- JustDeleteMe's suggested email, when deletion is by email
  request_email_body text,
  grace_period_days integer,
  deactivates_only boolean not null default false,
  source text not null default 'justdeleteme',   -- 'justdeleteme' | 'deleteme'
  updated_at timestamptz not null default now()
);
alter table public.site_directory enable row level security;
create policy sd_read on public.site_directory for select using (true);
create policy sd_admin on public.site_directory for all using (public.is_admin()) with check (public.is_admin());

-- Automation recipes: versioned step lists run by the runner worker.
create table public.recipes (
  id uuid primary key default gen_random_uuid(),
  domain text not null references public.site_directory(domain) on delete cascade,
  action text not null check (action in ('sign_in_check', 'remove_data', 'export_data', 'change_password', 'delete_account')),
  version integer not null default 1,
  status text not null default 'draft' check (status in ('draft', 'active', 'broken', 'retired')),
  steps jsonb not null,               -- see runner/src/recipe.ts for the step format
  checksum text not null default '',  -- sha256 of steps (set by trigger); a changed recipe needs the user's approval before first run
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_note text,
  updated_at timestamptz not null default now(),
  unique (domain, action, version)
);
alter table public.recipes enable row level security;
create policy recipes_read on public.recipes for select using (true);
create policy recipes_admin on public.recipes for all using (public.is_admin()) with check (public.is_admin());

-- The checksum is always computed here, never taken from the caller. Changed steps are unproven:
-- unattended runs wait until a supervised run succeeds again (last_success_at).
create or replace function public.recipes_checksum() returns trigger language plpgsql as $$
begin
  new.checksum := encode(sha256(convert_to(new.steps::text, 'UTF8')), 'hex');
  if tg_op = 'UPDATE' and new.checksum is distinct from old.checksum then
    new.last_success_at := null;
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger recipes_checksum before insert or update on public.recipes
  for each row execute function public.recipes_checksum();

-- Users vote for the next sites to automate.
create table public.recipe_votes (
  user_id uuid not null references public.profiles(id) on delete cascade,
  domain text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, domain)
);
alter table public.recipe_votes enable row level security;
create policy rv_self on public.recipe_votes for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create or replace view public.recipe_vote_counts as
  select domain, count(*)::int as votes from public.recipe_votes group by domain;

-- ---------------------------------------------------------------- inventory
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  site_name text not null,
  domain text not null,               -- registrable domain, or app id for android:// rows
  url text,
  username text not null default '',
  -- issues
  compromised boolean not null default false,
  compromised_count integer not null default 0,   -- times seen in Pwned Passwords
  reused_count integer not null default 0,        -- other items with the same password
  weak boolean not null default false,
  strength integer,                               -- 0..4
  breaches text[] not null default '{}',          -- HIBP breach names for this site + username
  has_password boolean not null default false,
  password_checked_at timestamptz,
  last_used_at timestamptz,
  -- what to do
  chosen_action text not null default 'undecided'
    check (chosen_action in ('undecided', 'keep_secure', 'remove_data', 'delete', 'ignore')),
  status text not null default 'new'
    check (status in ('new', 'reviewed', 'queued', 'in_progress', 'needs_you', 'request_sent',
                      'done', 'deactivated', 'failed', 'not_possible', 'ignored')),
  status_reason text,
  unattended_ok boolean not null default false,   -- automated sign-in / data removal may run without the user
  notes text,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, domain, username)
);
create index on public.accounts (user_id, status);
create trigger accounts_touch before update on public.accounts
  for each row execute function public.touch_updated_at();
alter table public.accounts enable row level security;
create policy accounts_self on public.accounts for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Which Google account(s) an item came from.
create table public.account_sources (
  account_id uuid not null references public.accounts(id) on delete cascade,
  google_account_id uuid not null references public.google_accounts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  source text not null default 'csv' check (source in ('csv', 'gmail', 'manual', 'checkup')),
  first_seen_at timestamptz not null default now(),
  primary key (account_id, google_account_id)
);
alter table public.account_sources enable row level security;
create policy as_self on public.account_sources for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Password ciphertext (service role only). One per account item.
create table public.credentials (
  account_id uuid primary key references public.accounts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  password_ciphertext text not null,  -- base64(iv || AES-GCM ciphertext) with the user's data key
  fingerprint text not null,          -- HMAC-SHA256(password) with a per-user key: reuse detection only
  pending_password_ciphertext text,   -- new password during a rotation, swapped in when the site confirms
  key_version integer not null default 1,
  updated_at timestamptz not null default now()
);
create index on public.credentials (user_id, fingerprint);
alter table public.credentials enable row level security;  -- no policies

-- Plan limit on inventory size (checked on insert).
create or replace function public.accounts_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim integer; n integer;
begin
  lim := public.feature_limit(new.user_id, 'inventory_items');
  if lim is null then return new; end if;
  select count(*) into n from public.accounts where user_id = new.user_id;
  if n >= lim then
    raise exception 'Your plan allows % accounts in the inventory. Upgrade to add more.', lim using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger accounts_limit before insert on public.accounts
  for each row execute function public.accounts_limit();

-- Timeline / audit log: everything DeleteMe did. Users read, only the service role writes.
create table public.account_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_id uuid references public.accounts(id) on delete cascade,
  kind text not null,                 -- 'imported', 'scan', 'action_chosen', 'run_step', 'vault_read', 'letter', ...
  message text not null,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on public.account_events (user_id, created_at desc);
create index on public.account_events (account_id, created_at desc);
alter table public.account_events enable row level security;
create policy ae_self_read on public.account_events for select using (user_id = auth.uid());

-- Record user choices in the timeline automatically.
create or replace function public.accounts_log_choice() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.chosen_action is distinct from old.chosen_action then
    insert into public.account_events (user_id, account_id, kind, message, data)
    values (new.user_id, new.id, 'action_chosen',
            'Action set to ' || replace(new.chosen_action, '_', ' '),
            jsonb_build_object('from', old.chosen_action, 'to', new.chosen_action));
  end if;
  return new;
end $$;
create trigger accounts_log_choice after update on public.accounts
  for each row execute function public.accounts_log_choice();

-- HIBP breach results per email address.
create table public.email_breaches (
  user_id uuid not null references public.profiles(id) on delete cascade,
  email text not null,
  breach_name text not null,
  breach_title text,
  breach_domain text,
  breach_date date,
  data_classes text[] not null default '{}',
  first_seen_at timestamptz not null default now(),
  primary key (user_id, email, breach_name)
);
alter table public.email_breaches enable row level security;
create policy eb_self_read on public.email_breaches for select using (user_id = auth.uid());

-- ---------------------------------------------------------------- approvals
-- Explicit per-site confirmations. Deletion needs the site's name typed.
create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  action text not null check (action in ('remove_data', 'export_data', 'change_password', 'delete_account')),
  typed_confirmation text,
  unattended boolean not null default false,   -- pre-approved: may run without the user watching
  recipe_checksum text,                        -- the recipe version approved; a changed recipe needs a new approval
  approved_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  used_at timestamptz,
  revoked_at timestamptz,
  constraint approvals_delete_typed check (action <> 'delete_account' or coalesce(length(typed_confirmation), 0) > 0)
);
create index on public.approvals (user_id, account_id);
alter table public.approvals enable row level security;
create policy approvals_self_read on public.approvals for select using (user_id = auth.uid());
-- Approvals are created through the automation function (it checks the typed name,
-- plan features and the "one watched run first" rule); users may revoke their own.
create policy approvals_self_revoke on public.approvals for update using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ---------------------------------------------------------------- schedules and runs
create table public.schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  job_type text not null check (job_type in ('security_scan', 'import_reminder', 'action_queue', 'deadline_check', 'gmail_discovery')),
  -- timing (see supabase/functions/_shared/schedule.ts)
  frequency text not null check (frequency in ('once', 'hourly', 'every_n_hours', 'daily', 'weekdays', 'weekly',
                                               'every_n_weeks', 'monthly_day', 'monthly_nth_weekday', 'cron')),
  interval_n integer not null default 1 check (interval_n between 1 and 52),
  weekdays integer[] not null default '{}',       -- 0 = Sunday .. 6 = Saturday
  day_of_month integer check (day_of_month between 1 and 31),
  nth integer check (nth between 1 and 5),        -- 5 = last
  time_of_day time not null default '09:00',
  timezone text not null default 'America/New_York',
  run_once_at timestamptz,
  cron text,
  window_start time,                              -- only run between window_start and window_end
  window_end time,
  scope jsonb not null default '{}',              -- { google_account_ids?: uuid[], filter?: 'compromised'|'all'|... }
  max_sites integer not null default 5 check (max_sites between 1 and 50),
  pause_seconds integer not null default 120 check (pause_seconds between 30 and 3600),
  missed_run text not null default 'run' check (missed_run in ('run', 'skip')),
  enabled boolean not null default true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.schedules (enabled, next_run_at);
create trigger schedules_touch before update on public.schedules
  for each row execute function public.touch_updated_at();
alter table public.schedules enable row level security;
create policy schedules_self on public.schedules for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Pause everything with one switch.
alter table public.profiles add column schedules_paused boolean not null default false;

create table public.runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  schedule_id uuid references public.schedules(id) on delete set null,
  job_type text not null,
  trigger text not null default 'schedule' check (trigger in ('schedule', 'manual')),
  status text not null default 'running' check (status in ('running', 'done', 'needs_you', 'failed', 'cancelled')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  summary jsonb not null default '{}',
  report text
);
create index on public.runs (user_id, started_at desc);
alter table public.runs enable row level security;
create policy runs_self_read on public.runs for select using (user_id = auth.uid());

-- One automated action on one site.
create table public.run_items (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references public.runs(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  action text not null,
  tier text not null check (tier in ('automated', 'assisted', 'letter')),
  recipe_id uuid references public.recipes(id),
  approval_id uuid references public.approvals(id),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'needs_you', 'waiting_final_ok', 'done', 'failed', 'stopped')),
  current_step text,
  needs_you_reason text,              -- 'mfa', 'captcha', 'email_link', 'final_ok', 'password', ...
  live_view_url text,
  browser_session_id text,
  evidence jsonb not null default '[]',   -- [{ kind: 'screenshot'|'email'|'signin_failed', at, ref }]
  error text,
  queued_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index on public.run_items (user_id, status);
alter table public.run_items enable row level security;
create policy ri_self_read on public.run_items for select using (user_id = auth.uid());

-- Monthly automation usage, for plan quotas.
create or replace view public.my_usage with (security_invoker = true) as
  select date_trunc('month', now()) as period,
         (select count(*) from public.run_items r
           where r.user_id = auth.uid() and r.tier = 'automated'
             and r.queued_at >= date_trunc('month', now()))::int as automation_runs,
         (select count(*) from public.accounts a where a.user_id = auth.uid())::int as inventory_items,
         (select count(*) from public.google_accounts g where g.user_id = auth.uid())::int as google_accounts;

-- ---------------------------------------------------------------- privacy request letters
create table public.privacy_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_id uuid references public.accounts(id) on delete set null,
  law text not null check (law in ('gdpr', 'ccpa', 'state', 'generic')),
  recipient text,
  subject text not null,
  body text not null,
  status text not null default 'draft' check (status in ('draft', 'drafted_in_gmail', 'sent', 'answered', 'overdue', 'closed')),
  gmail_draft_id text,
  sent_at timestamptz,
  deadline_at timestamptz,
  answered_at timestamptz,
  followup_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger privacy_requests_touch before update on public.privacy_requests
  for each row execute function public.touch_updated_at();
alter table public.privacy_requests enable row level security;
create policy pr_self on public.privacy_requests for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Deadline from the law when marked sent: GDPR one month (30 days), CCPA 45 days.
create or replace function public.privacy_requests_deadline() returns trigger
language plpgsql as $$
begin
  if new.sent_at is not null and (old is null or old.sent_at is null) and new.deadline_at is null then
    new.deadline_at := new.sent_at + case new.law when 'gdpr' then interval '30 days' else interval '45 days' end;
  end if;
  return new;
end $$;
create trigger privacy_requests_deadline before insert or update on public.privacy_requests
  for each row execute function public.privacy_requests_deadline();

-- ---------------------------------------------------------------- notifications
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null,                 -- 'run_report', 'needs_you', 'new_breach', 'deadline', 'import_reminder', ...
  title text not null,
  body text not null,
  link text,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  email_sent_at timestamptz,
  push_sent_at timestamptz,
  sms_sent_at timestamptz
);
create index on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;
create policy n_self_read on public.notifications for select using (user_id = auth.uid());
create policy n_self_mark on public.notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
create policy ps_self on public.push_subscriptions for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------- location notices shown at sign-up
create table public.location_notices (
  id uuid primary key default gen_random_uuid(),
  country text not null,              -- ISO code, or '*' for everyone
  region text,                        -- null = whole country
  severity text not null default 'info' check (severity in ('info', 'warning')),
  title text not null,
  body text not null,
  sort integer not null default 0
);
alter table public.location_notices enable row level security;
create policy ln_read on public.location_notices for select using (true);
create policy ln_admin on public.location_notices for all using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------- grants
revoke all on public.user_secrets, public.credentials, public.google_tokens from anon, authenticated;

-- ---------------------------------------------------------------- service helpers
-- Recount reused passwords for a user from credential fingerprints.
create or replace function public.refresh_reuse(p_user uuid) returns void
language sql security definer set search_path = public as $$
  update public.accounts a
     set reused_count = coalesce(x.n, 0)
    from (select a2.id, (select count(*) - 1 from public.credentials c2
                          where c2.user_id = p_user and c2.fingerprint = c.fingerprint) as n
            from public.accounts a2
            left join public.credentials c on c.account_id = a2.id
           where a2.user_id = p_user) x
   where a.id = x.id and a.reused_count is distinct from coalesce(x.n, 0)
$$;
revoke execute on function public.refresh_reuse(uuid) from public, anon, authenticated;
grant execute on function public.refresh_reuse(uuid) to service_role;

-- Bulk update of password facts after an import (service role).
create or replace function public.apply_password_stats(p_user uuid, p_rows jsonb) returns void
language sql security definer set search_path = public as $$
  update public.accounts a
     set has_password = true, weak = r.weak, strength = r.strength, password_checked_at = null
    from jsonb_to_recordset(p_rows) as r(id uuid, weak boolean, strength integer)
   where a.id = r.id and a.user_id = p_user
$$;
revoke execute on function public.apply_password_stats(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.apply_password_stats(uuid, jsonb) to service_role;

-- Inventory as the app shows it: each account with its directory facts, sources and
-- whether DeleteMe has automated steps for it.
create or replace view public.my_accounts with (security_invoker = true) as
  select a.*,
         d.name as directory_name, d.delete_url, d.privacy_url, d.privacy_email, d.difficulty, d.notes as directory_notes,
         d.grace_period_days, d.deactivates_only,
         coalesce((select array_agg(s.google_account_id) from public.account_sources s where s.account_id = a.id), '{}') as google_account_ids,
         coalesce((select array_agg(distinct r.action) from public.recipes r where r.domain = a.domain and r.status = 'active'), '{}') as automated_actions
    from public.accounts a
    left join public.site_directory d on d.domain = a.domain;
