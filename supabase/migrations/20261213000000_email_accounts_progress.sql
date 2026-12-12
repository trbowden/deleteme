-- Any email account, not just Google (Tim, 2026-12-12), and controls for background sign-in checks.
--
-- google_accounts keeps its name inside the database; the app calls them "email accounts".
--   provider: google (Gmail through Google sign-in), microsoft (Outlook/Hotmail/Live through Microsoft
--   sign-in), or an IMAP mailbox read with an app password (yahoo, aol, icloud, other + imap_host).
--   google_tokens holds the encrypted refresh token or app password for every provider.
alter table public.google_accounts
  add column provider text not null default 'google'
    check (provider in ('google', 'microsoft', 'yahoo', 'aol', 'icloud', 'other')),
  add column imap_host text check (imap_host is null or imap_host ~ '^[a-z0-9.-]+\.[a-z]{2,}$');

update public.features set name = 'Email accounts', description = 'How many email accounts you can add.' where key = 'google_accounts';
update public.features set name = 'Find accounts in your email', description = 'Reads sign-up and receipt emails to find accounts you never saved a password for.' where key = 'gmail_discovery';

-- Sign-in checks: a user can pause the queue; sign_in_batch_at marks when the current round started
-- (for the progress view). Only the automation function changes these: resuming signs in with saved
-- passwords, which needs two-step sign-in.
alter table public.profiles
  add column sign_in_checks_paused boolean not null default false,
  add column sign_in_batch_at timestamptz;

create or replace function public.profiles_guard_checks() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated' then
    new.sign_in_checks_paused := old.sign_in_checks_paused;
    new.sign_in_batch_at := old.sign_in_batch_at;
  end if;
  return new;
end $$;
create trigger profiles_guard_checks before update on public.profiles
  for each row execute function public.profiles_guard_checks();

-- Tim paused the first round on 2026-12-12 (no Claude spending until he says so): everyone starts
-- paused, and nothing runs until the user presses Resume or starts a new round themselves.
update public.profiles p set sign_in_checks_paused = true,
       sign_in_batch_at = case when exists (select 1 from public.accounts a where a.user_id = p.id and a.sign_in_check_due)
                               then coalesce((select min(a.sign_in_checked_at) from public.accounts a where a.user_id = p.id), now()) end;

create or replace function public.google_accounts_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim integer; n integer;
begin
  lim := public.feature_limit(new.user_id, 'google_accounts');
  select count(*) into n from public.google_accounts where user_id = new.user_id;
  if lim is not null and n >= lim then
    raise exception 'Your plan allows % email account(s). Upgrade to add more.', lim using errcode = 'P0001';
  end if;
  return new;
end $$;
