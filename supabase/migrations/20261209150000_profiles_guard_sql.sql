-- The guard that stops users from making themselves admin (or changing their email) only applies to
-- requests from the website, which always carry a signed-in user's token. Direct database sessions
-- (the Supabase SQL Editor, migrations) have no token and are trusted, so an owner can grant admin there.
create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and coalesce(auth.role(), '') <> 'service_role' and not public.is_admin() then
    if tg_op = 'UPDATE' then
      new.is_admin := old.is_admin;
      new.email := old.email;
    else
      new.is_admin := false;
    end if;
  end if;
  return new;
end $$;
