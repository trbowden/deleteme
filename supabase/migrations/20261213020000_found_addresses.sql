-- Other addresses found in the password list (Tim, 2026-12-12): the Email accounts page adds each
-- address the user's logins use as an email account (source 'found'). An address the user removes
-- is remembered in profiles.ignored_addresses so it isn't added again.
alter table public.google_accounts
  add column source text not null default 'manual' check (source in ('manual', 'found'));
alter table public.profiles
  add column ignored_addresses text[] not null default '{}';

-- Every address is listed; the plan limits how many BEraced works on (Tim, 2026-12-12). Addresses the
-- user added come first, then found ones, oldest first; those past the limit can't import passwords,
-- connect their mailbox or be searched until the user upgrades. Only addresses added by hand count
-- toward the insert limit, so found ones never stop the user adding their own.
create or replace function public.email_account_in_plan(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  with mine as (
    select g.id, row_number() over (order by (g.source = 'found'), g.created_at, g.id) as n,
           public.feature_limit(g.user_id, 'google_accounts') as lim
      from public.google_accounts g
     where g.user_id = (select user_id from public.google_accounts where id = p_id)
  )
  select coalesce((select lim is null or n <= lim from mine where id = p_id), false);
$$;
revoke all on function public.email_account_in_plan(uuid) from public, anon;
grant execute on function public.email_account_in_plan(uuid) to authenticated, service_role;

create or replace function public.google_accounts_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim integer; n integer;
begin
  if new.source = 'found' then
    -- listed for the user to see; a sanity cap only
    select count(*) into n from public.google_accounts where user_id = new.user_id;
    if n >= 200 then raise exception 'Too many email accounts' using errcode = 'P0001'; end if;
    return new;
  end if;
  lim := public.feature_limit(new.user_id, 'google_accounts');
  select count(*) into n from public.google_accounts where user_id = new.user_id and source <> 'found';
  if lim is not null and n >= lim then
    raise exception 'Your plan allows % email account(s). Upgrade to add more.', lim using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Bringing the user's password manager up to date (Tim, 2026-12-12): BEraced can't write to Google
-- Password Manager (or any other), so it lists what changed (passwords the robot changed, accounts
-- closed or on sites that are gone) until the user marks each one done there.
alter table public.accounts add column manager_synced_at timestamptz;
