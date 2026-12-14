-- Robot report v2 (Tim, 2026-12-14).
-- * "Signs in through another company" (Google, Microsoft...) counts as a definite answer: the user knows how to get in.
-- * 'allowing': checks on sites that didn't show a puzzle or turn the robot away, so the rate can be read on those.
-- * 'failing_sites': the sites where checks most often fail, so the finder can be fixed for them. Site names and
--   counts only; no user or account details.
create or replace function public.robot_report(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare out jsonb;
begin
  if not public.is_admin() and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  with checked as (
    select a.domain, a.sign_in_check as c from public.accounts a
     where a.sign_in_checked_at > now() - make_interval(days => greatest(1, least(p_days, 90)))
       and a.sign_in_check is not null
  ), open as (
    select a.*, d.delete_url as d_delete, d.privacy_email as d_email, d.privacy_form_url as d_form
      from public.accounts a left join public.site_directory d on d.domain = a.domain
     where a.status not in ('done', 'deactivated', 'ignored', 'site_gone')
       and coalesce(a.site_check->>'verdict', 'up') in ('up', 'moved')
  ), answered as (
    select * from checked where (c->>'signed_in')::boolean or c->>'problem' in ('password_refused', 'no_account', 'needs_code', 'other_domain')
  )
  select jsonb_build_object(
    'days', p_days,
    'checked', (select count(*) from checked),
    'answered', (select count(*) from answered),
    'allowing', (select count(*) from checked where coalesce(c->>'problem', '') not in ('captcha', 'blocked')),
    'signed_in', (select count(*) from checked where (c->>'signed_in')::boolean),
    'by_problem', coalesce((select jsonb_object_agg(p, n) from (select coalesce(c->>'problem', 'other') as p, count(*) as n from checked group by 1) x), '{}'),
    'failing_sites', coalesce((select jsonb_agg(jsonb_build_object('domain', domain, 'problem', p, 'n', n) order by n desc, domain)
        from (select domain, c->>'problem' as p, count(*) as n from checked
               where c->>'problem' in ('no_form', 'unclear', 'unreachable', 'other')
               group by 1, 2 order by 3 desc, 1 limit 40) f), '[]'),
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
