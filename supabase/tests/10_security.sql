-- Row-level security and plan-limit tests. Each block raises if an expectation fails.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000000a', 'tim@example.com', '{"full_name":"Tim","country":"us","region":"md","terms_version":"2026-12-08"}'),
  ('00000000-0000-0000-0000-00000000000b', 'other@example.com', '{}');

do $$ begin
  assert (select country = 'US' and region = 'MD' and terms_accepted_at is not null and not is_admin
            from public.profiles where email = 'tim@example.com'), 'profile made from sign-up metadata';
  assert (select plan_id = 'free' from public.subscriptions where user_id = '00000000-0000-0000-0000-00000000000a'), 'new users start on Free';
  assert public.effective_plan('00000000-0000-0000-0000-00000000000a') = 'free', 'effective plan free';
  assert public.has_feature('00000000-0000-0000-0000-00000000000a', 'guided_deletion'), 'free has guided deletion';
  assert not public.has_feature('00000000-0000-0000-0000-00000000000a', 'unattended_deletions'), 'free lacks unattended deletions';
  assert public.feature_limit('00000000-0000-0000-0000-00000000000a', 'google_accounts') = 1, 'free allows 1 Google account';
end $$;

create or replace function pg_temp.as_user(uid text, aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false), set_config('request.jwt.claim.aal', aal, false),
         set_config('request.jwt.claim.role', 'authenticated', false);
$$;

-- user A works with their own data
select null from pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
set role authenticated;
insert into public.google_accounts (user_id, label, email) values ('00000000-0000-0000-0000-00000000000a', 'Personal', 'tim@gmail.com');
insert into public.accounts (user_id, site_name, domain, username) values ('00000000-0000-0000-0000-00000000000a', 'Dropbox', 'dropbox.com', 'tim@gmail.com');
update public.accounts set chosen_action = 'delete' where domain = 'dropbox.com';
do $$ begin
  assert (select count(*) from public.account_events where kind = 'action_chosen') = 1, 'choice logged';
  assert (select count(*) from public.my_entitlements) > 10, 'entitlements visible';
  assert (select active from public.my_entitlements where feature_key = 'guided_deletion'), 'entitlement active';
end $$;
-- cannot make self admin, cannot change plan
update public.profiles set is_admin = true where id = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  begin
    update public.subscriptions set plan_id = 'pro';
    raise exception 'subscription writable';
  exception when insufficient_privilege then null;
  end;
end $$;
do $$ begin
  assert not (select is_admin from public.profiles where id = '00000000-0000-0000-0000-00000000000a'), 'no self-admin';
  assert public.effective_plan('00000000-0000-0000-0000-00000000000a') = 'free', 'no self-upgrade';
end $$;
-- second Google account refused on Free
do $$ begin
  begin
    insert into public.google_accounts (user_id, label, email) values ('00000000-0000-0000-0000-00000000000a', 'Work', 'tim@work.com');
    raise exception 'limit not enforced';
  exception when sqlstate 'P0001' then null;
  end;
end $$;
-- secrets tables are closed
do $$ begin
  begin
    perform 1 from public.credentials;
    raise exception 'credentials readable';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.user_secrets;
    raise exception 'user_secrets readable';
  exception when insufficient_privilege then null;
  end;
end $$;
-- approvals cannot be created by the user directly
do $$ begin
  begin
    insert into public.approvals (user_id, account_id, action, typed_confirmation)
      select user_id, id, 'delete_account', 'Dropbox' from public.accounts limit 1;
    raise exception 'approval insert allowed';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- user B sees nothing of A's
select null from pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
set role authenticated;
do $$ begin
  assert (select count(*) from public.accounts) = 0, 'B cannot see A accounts';
  assert (select count(*) from public.google_accounts) = 0, 'B cannot see A google accounts';
  assert (select count(*) from public.account_events) = 0, 'B cannot see A events';
  assert (select count(*) from public.profiles) = 1, 'B sees only own profile';
end $$;
update public.accounts set status = 'done';
reset role;
do $$ begin
  assert (select status from public.accounts where domain = 'dropbox.com') = 'new', 'B cannot update A';
end $$;

-- paid plan only counts while active
update public.subscriptions set plan_id = 'pro', status = 'past_due' where user_id = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  assert public.effective_plan('00000000-0000-0000-0000-00000000000a') = 'free', 'past_due falls back to free';
end $$;
update public.subscriptions set status = 'active' where user_id = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  assert public.has_feature('00000000-0000-0000-0000-00000000000a', 'unattended_deletions'), 'pro has unattended';
end $$;
-- user switch turns an optional feature off
insert into public.user_feature_prefs values ('00000000-0000-0000-0000-00000000000a', 'gmail_discovery', false);
do $$ begin
  assert not public.has_feature('00000000-0000-0000-0000-00000000000a', 'gmail_discovery'), 'switched off';
end $$;

-- privacy request deadlines
insert into public.privacy_requests (user_id, law, subject, body, sent_at)
  values ('00000000-0000-0000-0000-00000000000a', 'ccpa', 's', 'b', '2026-12-01');
do $$ begin
  assert (select deadline_at::date from public.privacy_requests limit 1) = '2027-01-15', 'CCPA 45 days';
end $$;

-- visitors see the pricing table, nothing personal
set role anon;
do $$ begin
  assert (select count(*) from public.plans) >= 3, 'anon reads plans';
  begin
    perform 1 from public.accounts;
    raise exception 'anon reads accounts';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- a direct database session (no token, like the SQL Editor) can grant admin
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false);
update public.profiles set is_admin = true where id = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  assert (select is_admin from public.profiles where id = '00000000-0000-0000-0000-00000000000a'), 'SQL editor can grant admin';
end $$;
update public.profiles set is_admin = false where id = '00000000-0000-0000-0000-00000000000a';

-- comp plans win while they last; users can't suspend-proof themselves
update public.subscriptions set plan_id = 'free', status = 'active', comp_plan_id = 'pro', comp_until = now() + interval '1 day'
 where user_id = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  assert public.effective_plan('00000000-0000-0000-0000-00000000000a') = 'pro', 'comp plan applies';
end $$;
update public.subscriptions set comp_until = now() - interval '1 day' where user_id = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  assert public.effective_plan('00000000-0000-0000-0000-00000000000a') = 'free', 'expired comp ends';
end $$;
update public.subscriptions set comp_plan_id = null, comp_until = null where user_id = '00000000-0000-0000-0000-00000000000a';
update public.profiles set suspended_at = now() where id = '00000000-0000-0000-0000-00000000000a';
select null from pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
set role authenticated;
update public.profiles set suspended_at = null where id = '00000000-0000-0000-0000-00000000000a';
reset role;
do $$ begin
  assert (select suspended_at from public.profiles where id = '00000000-0000-0000-0000-00000000000a') is not null, 'user cannot lift suspension';
end $$;
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false);
update public.profiles set suspended_at = null where id = '00000000-0000-0000-0000-00000000000a';

-- Feature wording: the breach alerts feature has its plain-language name
do $$ begin
  if (select name from public.features where key = 'hibp_breaches') <> 'Data breach alerts' then
    raise exception 'hibp_breaches feature name not updated';
  end if;
end $$;

-- Rename: no product text says DeleteMe any more
do $$ begin
  if exists (select 1 from public.features where name ~ '(?<!Just)DeleteMe' or description ~ '(?<!Just)DeleteMe')
     or exists (select 1 from public.location_notices where title ~ '(?<!Just)DeleteMe' or body ~ '(?<!Just)DeleteMe')
     or exists (select 1 from public.plans where description ~ '(?<!Just)DeleteMe') then
    raise exception 'DeleteMe still appears in product text';
  end if;
end $$;

-- Claude automation: settings are readable but only admins change them; run modes are checked
do $$ begin
  if (select value #>> '{}' from public.app_settings where key = 'ai_runs') is distinct from 'users' then
    raise exception 'ai_runs setting missing';
  end if;
end $$;
select null from pg_temp.as_user('00000000-0000-0000-0000-00000000000a', 'aal2');
set role authenticated;
do $$ begin
  if (select count(*) from public.app_settings) < 1 then raise exception 'settings not readable'; end if;
end $$;
update public.app_settings set value = '"off"' where key = 'ai_runs';
reset role;
do $$ begin
  if (select value #>> '{}' from public.app_settings where key = 'ai_runs') <> 'users' then
    raise exception 'non-admin changed ai_runs';
  end if;
  begin
    insert into public.run_items (user_id, account_id, action, tier, mode)
      select '00000000-0000-0000-0000-00000000000a', id, 'delete_account', 'automated', 'robot' from public.accounts limit 1;
    raise exception 'bad run mode accepted';
  exception when check_violation then null;
  end;
end $$;
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false);

-- Dead sites: the new status is allowed and the app's view shows the site check
do $$
declare aid uuid;
begin
  insert into public.accounts (user_id, site_name, domain, username)
    values ('00000000-0000-0000-0000-00000000000a', 'Gone Site', 'gone-site.example', 'sitegone-test') returning id into aid;
  update public.accounts set status = 'site_gone', site_check = '{"verdict":"gone"}' where id = aid;
  if (select site_check->>'verdict' from public.my_accounts where id = aid) is distinct from 'gone' then
    raise exception 'my_accounts misses site_check';
  end if;
  begin
    update public.accounts set status = 'vanished' where id = aid;
    raise exception 'bad status accepted';
  exception when check_violation then null;
  end;
  delete from public.accounts where id = aid;
end $$;

-- sign-in check columns: shown by my_accounts, and a signed-in user can't set them directly
do $$
declare aid uuid;
begin
  insert into public.accounts (user_id, site_name, domain, username)
    values ('00000000-0000-0000-0000-00000000000a', 'Check Site', 'check-site.example', 'check-test') returning id into aid;
  update public.accounts set sign_in_check = '{"signed_in":true}', sign_in_checked_at = now() where id = aid;
  if (select sign_in_check->>'signed_in' from public.my_accounts where id = aid) is distinct from 'true' then
    raise exception 'my_accounts misses sign_in_check';
  end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', true);
  update public.accounts set sign_in_check_due = true, sign_in_check = '{"signed_in":false}', notes = 'mine' where id = aid;
  reset role;
  if (select sign_in_check_due or sign_in_check->>'signed_in' = 'false' or notes is distinct from 'mine' from public.accounts where id = aid) then
    raise exception 'a user could set sign-in check columns (or lost their own edit)';
  end if;
  delete from public.accounts where id = aid;
end $$;

-- email accounts: provider and IMAP host checked; sign-in check controls can't be changed by the user directly
do $$
declare gid uuid;
begin
  select id into gid from public.google_accounts where user_id = '00000000-0000-0000-0000-00000000000a' limit 1;
  update public.google_accounts set provider = 'yahoo', imap_host = 'imap.mail.yahoo.com' where id = gid;
  begin
    update public.google_accounts set provider = 'myspace' where id = gid;
    raise exception 'bad provider accepted';
  exception when check_violation then null;
  end;
  begin
    update public.google_accounts set imap_host = 'imap.example.com; drop' where id = gid;
    raise exception 'bad imap host accepted';
  exception when check_violation then null;
  end;
  update public.google_accounts set provider = 'google', imap_host = null where id = gid;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);
  update public.profiles set sign_in_checks_paused = true, full_name = 'Checker' where id = '00000000-0000-0000-0000-00000000000a';
  reset role;
  if (select sign_in_checks_paused or full_name is distinct from 'Checker' from public.profiles where id = '00000000-0000-0000-0000-00000000000a') then
    raise exception 'a user could change sign-in check controls (or lost their own edit)';
  end if;
end $$;

-- built-in sign-in checks: users can't count moves or read the toolbox's statistics; new run modes accepted
do $$
declare n int;
begin
  perform public.bump_move_stats(array['path:/login', 'signin_link'], 'signin_link');
  if (select wins from public.builtin_move_stats where move = 'signin_link') <> 1 then raise exception 'move stats not counted'; end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}', true);
  begin
    perform public.bump_move_stats(array['x'], 'x');
    raise exception 'a user could count toolbox moves';
  exception when insufficient_privilege then null;
  end;
  select count(*) into n from public.builtin_move_stats;
  reset role;
  if n > 0 then raise exception 'a user could read the toolbox statistics'; end if;
  delete from public.builtin_move_stats;
  if (select count(*) from public.app_settings where key = 'sign_in_checks') <> 1 then raise exception 'sign_in_checks setting missing'; end if;
end $$;

-- found addresses: the source is checked
do $$
declare gid uuid;
begin
  select id into gid from public.google_accounts where user_id = '00000000-0000-0000-0000-00000000000a' limit 1;
  begin
    update public.google_accounts set source = 'stolen' where id = gid;
    raise exception 'bad source accepted';
  exception when check_violation then null;
  end;
  update public.google_accounts set source = 'manual' where id = gid;
end $$;

-- found addresses are always listed; the plan limit decides which are used, addresses added by hand first
do $$
declare gid uuid; fid uuid; lim int; i int;
begin
  select id into gid from public.google_accounts where user_id = '00000000-0000-0000-0000-00000000000a' and source = 'manual' order by created_at limit 1;
  lim := public.feature_limit('00000000-0000-0000-0000-00000000000a', 'google_accounts');
  for i in 1..coalesce(lim, 1) + 2 loop
    insert into public.google_accounts (user_id, label, email, source) values ('00000000-0000-0000-0000-00000000000a', 'f' || i, 'found' || i || '@example.org', 'found') returning id into fid;
  end loop;
  if not public.email_account_in_plan(gid) then raise exception 'the address added by hand lost its place to found ones'; end if;
  if lim is not null and public.email_account_in_plan(fid) then raise exception 'an address past the plan limit counts as in plan'; end if;
  delete from public.google_accounts where source = 'found' and user_id = '00000000-0000-0000-0000-00000000000a';
end $$;

-- clean slate: people-search opt-outs are private, the robot report is for admins, "still use it?" is checked
select null from pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
set role authenticated;
insert into public.broker_optouts (user_id, broker) values ('00000000-0000-0000-0000-00000000000a', 'spokeo');
update public.accounts set in_use = 'no' where domain = 'dropbox.com';
do $$ begin
  begin
    insert into public.broker_optouts (user_id, broker) values ('00000000-0000-0000-0000-00000000000b', 'whitepages');
    raise exception 'a user could write another user''s opt-outs';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.robot_report(7);
    raise exception 'a user could read the robot report';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.accounts set in_use = 'maybe' where domain = 'dropbox.com';
    raise exception 'bad in_use accepted';
  exception when check_violation then null;
  end;
  assert (select in_use = 'no' from public.my_accounts where domain = 'dropbox.com'), 'in_use shows in my_accounts';
end $$;
reset role;
select null from pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
set role authenticated;
do $$ begin
  assert (select count(*) from public.broker_optouts) = 0, 'opt-outs are private';
end $$;
reset role;
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'service_role', false);
do $$ begin
  assert (public.robot_report(7)->>'open_live')::int >= 0, 'robot report runs';
end $$;
select set_config('request.jwt.claim.role', '', false);
delete from public.broker_optouts;

-- Plans (2026-12-15): Max for up to 100 email accounts; the plans table splits what only BEraced does
do $$ begin
  assert (select price_month_cents = 2000 and price_year_cents = 20000 from public.plans where id = 'max'), 'Max is $20 a month';
  assert (select limit_value = 100 from public.plan_features where plan_id = 'max' and feature_key = 'google_accounts'), 'Max allows 100 email accounts';
  assert (select enabled from public.plan_features where plan_id = 'max' and feature_key = 'unattended_deletions'), 'Max has everything in Pro';
  assert (select count(*) from public.features where only_beraced) >= 5, 'competitive edge marked';
  assert (select not listed from public.features where key = 'family_mode'), 'unbuilt features are not listed';
  assert (select bool_and(enabled) from public.plan_features where feature_key = 'data_brokers'), 'people-search opt-outs on every plan';
  assert not exists (select 1 from public.plans where description ilike '%google%'), 'plans name email accounts, not Google';
end $$;
