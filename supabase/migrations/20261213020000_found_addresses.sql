-- Other addresses found in the password list (Tim, 2026-12-12): the Email accounts page adds each
-- address the user's logins use as an email account (source 'found'). An address the user removes
-- is remembered in profiles.ignored_addresses so it isn't added again.
alter table public.google_accounts
  add column source text not null default 'manual' check (source in ('manual', 'found'));
alter table public.profiles
  add column ignored_addresses text[] not null default '{}';
