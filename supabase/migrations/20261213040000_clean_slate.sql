-- Clean slate (Tim, 2026-12-13): BEraced's robot finds a way to close every account it can reach, the
-- app guides the user a few steps at a time, and the admin sees how well the robot is doing.

-- What the robot learned about closing accounts and changing passwords on a site, shared by everyone
-- (filled from the site's public help and privacy pages; blanks only, never overwritten).
alter table public.site_directory
  add column privacy_form_url text,      -- a privacy or deletion request form (may be on a privacy platform)
  add column change_password_url text;   -- the site's change-password page (/.well-known/change-password)

-- "Do you still use this?" and the user's own password changes (for the password manager update).
alter table public.accounts
  add column in_use text check (in_use in ('yes', 'no', 'unsure')),
  add column password_changed_at timestamptz;

-- The weekly "3 things this week" email, on unless the user turns it off.
alter table public.profiles
  add column weekly_email boolean not null default true,
  add column weekly_email_at timestamptz;

-- People-search (data broker) opt-outs the user has done; the list of brokers lives in the app.
create table public.broker_optouts (
  user_id uuid not null references public.profiles(id) on delete cascade,
  broker text not null check (broker ~ '^[a-z0-9-]{2,40}$'),
  done_at timestamptz not null default now(),
  primary key (user_id, broker)
);
alter table public.broker_optouts enable row level security;
create policy bo_self on public.broker_optouts for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.broker_optouts to authenticated;

-- a.* is expanded when a view is created, so the view is rebuilt to include the new columns
drop view public.my_accounts;
create view public.my_accounts with (security_invoker = true) as
  select a.*,
         d.name as directory_name, d.delete_url, d.privacy_url, d.privacy_email, d.difficulty, d.notes as directory_notes,
         d.grace_period_days, d.deactivates_only, d.privacy_form_url, d.change_password_url,
         coalesce((select array_agg(s.google_account_id) from public.account_sources s where s.account_id = a.id), '{}') as google_account_ids,
         coalesce((select array_agg(distinct r.action) from public.recipes r where r.domain = a.domain and r.status = 'active'), '{}') as automated_actions,
         (select min(s.first_seen_at) from public.account_sources s where s.account_id = a.id and s.source = 'gmail') as found_in_mail_at
    from public.accounts a
    left join public.site_directory d on d.domain = a.domain;
grant select on public.my_accounts to authenticated;

-- The robot report for Admin: how often the built-in check gets a definite answer, and how often
-- BEraced knows a way to close an open account on a live site. Counts only, no user details.
create or replace function public.robot_report(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare out jsonb;
begin
  if not public.is_admin() and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  with checked as (
    select a.sign_in_check as c from public.accounts a
     where a.sign_in_checked_at > now() - make_interval(days => greatest(1, least(p_days, 90)))
       and a.sign_in_check is not null
  ), open as (
    select a.*, d.delete_url as d_delete, d.privacy_email as d_email, d.privacy_form_url as d_form
      from public.accounts a left join public.site_directory d on d.domain = a.domain
     where a.status not in ('done', 'deactivated', 'ignored', 'site_gone')
       and coalesce(a.site_check->>'verdict', 'up') in ('up', 'moved')
  )
  select jsonb_build_object(
    'days', p_days,
    'checked', (select count(*) from checked),
    'answered', (select count(*) from checked where (c->>'signed_in')::boolean or c->>'problem' in ('password_refused', 'no_account', 'needs_code')),
    'signed_in', (select count(*) from checked where (c->>'signed_in')::boolean),
    'by_problem', coalesce((select jsonb_object_agg(p, n) from (select coalesce(c->>'problem', 'other') as p, count(*) as n from checked group by 1) x), '{}'),
    'open_live', (select count(*) from open),
    'close_known', (select count(*) from open where coalesce(d_delete, '') <> '' or coalesce(d_email, '') <> '' or coalesce(d_form, '') <> ''
                      or coalesce(sign_in_check->>'delete_page', '') <> '' or coalesce(sign_in_check->'close'->>'help_page', '') <> ''
                      or coalesce(sign_in_check->'close'->>'privacy_form', '') <> '' or coalesce(sign_in_check->'close'->>'privacy_email', '') <> ''),
    'learned_sites', (select count(*) from public.recipes where action = 'sign_in_check' and status = 'active')
  ) into out;
  return out;
end $$;
revoke all on function public.robot_report(integer) from public, anon;
grant execute on function public.robot_report(integer) to authenticated, service_role;
