-- Claude-guided automation (see supabase/functions/_shared/browser-agent.ts).
--   * A run can be driven by Claude instead of a recipe ("mode = claude"). Such runs are always
--     watched, and every irreversible click waits for the user's OK.
--   * A successful Claude run is saved as the site's next recipe version (source = 'claude').
--     Like any changed recipe it has no last_success_at yet, so unattended runs wait until it
--     has worked once with someone watching.
--   * Claude-written guided steps are cached per site.
--   * app_settings.ai_runs decides who may start Claude runs: 'off', 'admins' or 'users'.

create table public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
create policy app_settings_read on public.app_settings for select to authenticated using (true);
create policy app_settings_admin on public.app_settings for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.app_settings to authenticated;
grant all on public.app_settings to service_role;

insert into public.app_settings (key, value) values ('ai_runs', '"users"') on conflict (key) do nothing;

alter table public.recipes
  add column source text not null default 'manual' check (source in ('manual', 'claude')),
  add column learned_from uuid references public.run_items(id) on delete set null,
  add column review_note text;

alter table public.run_items
  add column mode text not null default 'recipe' check (mode in ('recipe', 'claude')),
  add column ai_trace jsonb not null default '[]',
  add column ai_turns integer not null default 0,
  add column ai_input_tokens integer not null default 0,
  add column ai_output_tokens integer not null default 0;

alter table public.site_directory
  add column ai_guide text,
  add column ai_guide_action text,
  add column ai_guide_at timestamptz;

-- Admins see every run (for the Claude usage and recipe review screens); users still see only theirs.
create policy run_items_admin_read on public.run_items for select to authenticated using (public.is_admin());
