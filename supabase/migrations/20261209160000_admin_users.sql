-- Admin user management: complimentary plans and suspended accounts.

-- A comp plan overrides the paid plan while it lasts (null until = no end). Stripe never touches it.
alter table public.subscriptions
  add column comp_plan_id text references public.plans(id),
  add column comp_until timestamptz,
  add column comp_note text;

-- Suspended people can't sign in (auth ban, set by the admin function) and their schedules don't run.
alter table public.profiles
  add column suspended_at timestamptz,
  add column suspended_reason text;

create or replace function public.effective_plan(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select case
              when s.comp_plan_id is not null and (s.comp_until is null or s.comp_until > now()) then s.comp_plan_id
              when s.status in ('active', 'trialing') then s.plan_id
              else 'free' end
       from public.subscriptions s where s.user_id = p_user),
    'free')
$$;

-- Users still can't change their own suspension or comp (comp is on subscriptions, which users can't write).
create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and coalesce(auth.role(), '') <> 'service_role' and not public.is_admin() then
    if tg_op = 'UPDATE' then
      new.is_admin := old.is_admin;
      new.email := old.email;
      new.suspended_at := old.suspended_at;
      new.suspended_reason := old.suspended_reason;
    else
      new.is_admin := false;
      new.suspended_at := null;
      new.suspended_reason := null;
    end if;
  end if;
  return new;
end $$;
