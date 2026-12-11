-- Dead-site detection: BEraced checks whether a site still exists (after a robot run fails to
-- reach it, or when the user asks), tells the user, and lets them remove the account and its
-- saved password in one click (status site_gone).
alter table public.accounts
  add column site_check jsonb,                 -- last check: dns, web tries, archive date, verdict, reason
  add column site_checked_at timestamptz,
  add column site_down_since timestamptz,      -- first check that found nothing answering
  add column site_check_due boolean not null default false;  -- queued for the 5-minute tick

alter table public.accounts drop constraint accounts_status_check;
alter table public.accounts add constraint accounts_status_check
  check (status in ('new', 'reviewed', 'queued', 'in_progress', 'needs_you', 'request_sent',
                    'done', 'deactivated', 'failed', 'not_possible', 'ignored', 'site_gone'));

create index accounts_site_check_due on public.accounts (site_checked_at) where site_check_due or site_down_since is not null;

-- a.* is expanded when a view is created, so the view is rebuilt to include the new columns
drop view public.my_accounts;
create view public.my_accounts with (security_invoker = true) as
  select a.*,
         d.name as directory_name, d.delete_url, d.privacy_url, d.privacy_email, d.difficulty, d.notes as directory_notes,
         d.grace_period_days, d.deactivates_only,
         coalesce((select array_agg(s.google_account_id) from public.account_sources s where s.account_id = a.id), '{}') as google_account_ids,
         coalesce((select array_agg(distinct r.action) from public.recipes r where r.domain = a.domain and r.status = 'active'), '{}') as automated_actions
    from public.accounts a
    left join public.site_directory d on d.domain = a.domain;
grant select on public.my_accounts to authenticated;
