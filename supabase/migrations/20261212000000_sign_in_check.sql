-- Sign-in checks: the robot signs in by itself, looks through the account's settings and reports
-- what BEraced could do there (delete, remove data, change the password, download data, two-step
-- sign-in). It never changes anything, so it may run without the user watching (Tim, 2026-12-11).
-- When the site check found the old address now sends visitors to a new one, the robot follows it
-- there (app_settings.follow_moved_sites, default on).
alter table public.accounts
  add column sign_in_check jsonb,                     -- the last report (see _shared/browser-agent.ts CheckReport) plus at and domain
  add column sign_in_checked_at timestamptz,
  add column sign_in_check_due boolean not null default false;  -- queued for the 5-minute tick

create index accounts_sign_in_check_due on public.accounts (updated_at) where sign_in_check_due;

insert into public.app_settings (key, value) values ('follow_moved_sites', 'true') on conflict (key) do nothing;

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

-- Only BEraced writes these: a queued check signs in with the saved password, so it must be started
-- through the automation function (which requires two-step sign-in), and reports come from the robot.
create or replace function public.accounts_guard_sign_in_check() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated' then
    new.sign_in_check := old.sign_in_check;
    new.sign_in_checked_at := old.sign_in_checked_at;
    new.sign_in_check_due := old.sign_in_check_due;
  end if;
  return new;
end $$;
create trigger accounts_guard_sign_in_check before update on public.accounts
  for each row execute function public.accounts_guard_sign_in_check();
