-- Plans (Tim, 2026-12-15): BEraced cleans up any email account, not only Google; a Max plan ($20/month) for up to
-- 100 email accounts; the plans table shows what only BEraced does apart from what other privacy services also do.

alter table public.features add column if not exists only_beraced boolean not null default false; -- the competitive edge
alter table public.features add column if not exists listed boolean not null default true;        -- shown on the plans table

-- Wording: email accounts of any provider
update public.plans set description = 'Find your riskiest accounts and fix them, one email account.' where id = 'free';
update public.plans set description = 'Weekly checks and automated clean-up for up to 3 email accounts.' where id = 'plus';
update public.plans set description = 'Daily checks, hands-off deletions and every extra, for up to 10 email accounts.' where id = 'pro';

-- Max: everything in Pro, for up to 100 email accounts (families and small teams)
insert into public.plans (id, name, description, price_month_cents, price_year_cents, trial_days, sort, active)
values ('max', 'Max', 'Everything in Pro for up to 100 email accounts: for families and small teams.', 2000, 20000, 14, 3, true)
on conflict (id) do update set name = excluded.name, description = excluded.description, price_month_cents = excluded.price_month_cents,
  price_year_cents = excluded.price_year_cents, trial_days = excluded.trial_days, sort = excluded.sort, active = true, updated_at = now();

-- New rows for what BEraced already does on every plan
insert into public.features (key, name, description, category, optional, sort) values
  ('password_manager_update', 'Password manager update', 'A list of the passwords BEraced changed and the accounts you closed, ready to bring into your password manager.', 'core', false, 105),
  ('dead_sites', 'Dead-site clean-up', 'Finds accounts on sites that no longer exist and clears them, with their saved passwords, in one click.', 'core', false, 25)
on conflict (key) do nothing;

insert into public.plan_features (plan_id, feature_key, enabled, limit_value, addon_price_month_cents)
select p.id, f.key, true, null, null from public.plans p cross join (values ('password_manager_update'), ('dead_sites')) f(key)
on conflict (plan_id, feature_key) do nothing;

-- Max copies Pro, with higher limits
insert into public.plan_features (plan_id, feature_key, enabled, limit_value, addon_price_month_cents)
select 'max', feature_key, enabled,
       case feature_key when 'google_accounts' then 100 when 'inventory_items' then 25000 when 'automation_runs' then 500 else limit_value end,
       addon_price_month_cents
  from public.plan_features where plan_id = 'pro'
on conflict (plan_id, feature_key) do update set enabled = excluded.enabled, limit_value = excluded.limit_value,
  addon_price_month_cents = excluded.addon_price_month_cents;

-- People-search opt-outs are guided steps (the user files them), on every plan; it was an add-on that described
-- filing requests for the user, which BEraced doesn't do.
update public.features set name = 'People-search opt-outs',
  description = 'Step-by-step opt-outs from 12 big people-search sites, plus California''s one-step DROP, with a reminder to re-check every 90 days.'
 where key = 'data_brokers';
update public.plan_features set enabled = true, addon_price_month_cents = null where feature_key = 'data_brokers';

-- Fix wording that named Gmail and Google only
update public.features set description = 'Reads sign-up and receipt emails in your email accounts to find accounts you never saved a password for.' where key = 'gmail_discovery';
update public.features set description = 'GDPR and CCPA deletion letters, written for you to send, with deadline tracking.' where key = 'request_letters';
update public.features set name = 'Guided clean-up',
  description = 'Fix 5 today: one account at a time, with direct links to close it, change its password or clear it.' where key = 'guided_deletion';
update public.features set description = 'One email a week with your next 3 steps and what changed.' where key = 'weekly_digest';

-- What only BEraced does (the comparison with Incogni, Optery, Privacy Bee, Kanary, Aura, OneRep, EasyOptOuts,
-- Cloaked, Mozilla Monitor and DeleteMyInfo, 2026-12-13): it works from the user's own logins and email.
update public.features set only_beraced = key in (
  'inventory_items', 'dead_sites', 'gmail_discovery', 'automation_runs', 'guided_deletion', 'password_rotation',
  'password_manager_update', 'unattended_deletions', 'unused_finder', 'subscription_cleanup');

-- Not built yet: kept for later, not shown on the plans table
update public.features set listed = false where key in ('family_mode', 'recovery_map', 'phone_exposure', 'encrypted_backup', 'email_aliases', 'mfa_guide');
