-- Built-in sign-in check (Tim, 2026-12-12): sign-in checks no longer use Claude. The runner finds the
-- sign-in form with a toolbox of known moves (runner/src/signin.ts), learns a recipe for the site when
-- it works, and sites it can't learn are taught once by a user ("Show BEraced once", mode 'teach').
--   * run_items.mode: 'builtin' (built-in check) and 'teach' (the user shows the way).
--   * recipes.source: 'builtin' (learned by the routine) and 'taught' (recorded from a user).
--   * builtin_move_stats: how often each move found a sign-in form, so the best are tried first.
--   * app_settings.sign_in_checks: who may start built-in checks ('users', 'admins', 'off').

alter table public.run_items drop constraint if exists run_items_mode_check;
alter table public.run_items add constraint run_items_mode_check check (mode in ('recipe', 'claude', 'builtin', 'teach'));

alter table public.recipes drop constraint if exists recipes_source_check;
alter table public.recipes add constraint recipes_source_check check (source in ('manual', 'claude', 'builtin', 'taught'));

create table public.builtin_move_stats (
  move text primary key,
  tries integer not null default 0,
  wins integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.builtin_move_stats enable row level security;
create policy builtin_move_stats_admin_read on public.builtin_move_stats for select to authenticated using (public.is_admin());
grant select on public.builtin_move_stats to authenticated;
grant all on public.builtin_move_stats to service_role;

-- one call per run: every move tried counts a try, the one that found the form counts a win
create or replace function public.bump_move_stats(p_moves text[], p_win text) returns void
language sql security definer set search_path = public as $$
  insert into public.builtin_move_stats as s (move, tries, wins)
  select m, 1, case when m = p_win then 1 else 0 end from unnest(p_moves) as m
  on conflict (move) do update set tries = s.tries + 1, wins = s.wins + excluded.wins, updated_at = now();
$$;
revoke all on function public.bump_move_stats(text[], text) from public, anon, authenticated;
grant execute on function public.bump_move_stats(text[], text) to service_role;

insert into public.app_settings (key, value) values ('sign_in_checks', '"users"') on conflict (key) do nothing;
