-- Scheduled work. One pg_cron job every 5 minutes calls the `jobs` edge function, which
-- runs due user schedules, continues password checks, checks request deadlines and sends
-- notifications. A weekly job refreshes the deletion directory.
-- Skipped (with a notice) where pg_cron, pg_net or vault are missing, e.g. local tests.
-- The project's URL comes from the vault secret `project_url` (https://<ref>.supabase.co), added once at setup.

do $$ begin create extension if not exists pg_cron; exception when others then raise notice 'pg_cron unavailable'; end $$;
do $$ begin create extension if not exists pg_net; exception when others then raise notice 'pg_net unavailable'; end $$;

-- Token the cron job sends; the function compares it with jobs_token_ok().
create or replace function public.jobs_token_ok(p_token text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  if p_token is null or length(p_token) < 32 then return false; end if;
  begin
    execute 'select decrypted_secret from vault.decrypted_secrets where name = ''jobs_cron_token''' into v;
  exception when others then
    return false;
  end;
  return v is not null and v = p_token;
end $$;
revoke execute on function public.jobs_token_ok(text) from public, anon, authenticated;
grant execute on function public.jobs_token_ok(text) to service_role;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron')
     or not exists (select 1 from pg_namespace where nspname = 'net')
     or not exists (select 1 from pg_namespace where nspname = 'vault') then
    raise notice 'pg_cron, pg_net or vault not available; schedules not created';
    return;
  end if;
  if not exists (select 1 from vault.secrets where name = 'jobs_cron_token') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'jobs_cron_token',
                                'Lets pg_cron call the jobs function');
  end if;
  perform cron.schedule('deleteme-jobs-tick', '*/5 * * * *', $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/jobs',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-cron-token', (select decrypted_secret from vault.decrypted_secrets where name = 'jobs_cron_token')),
      body := '{"mode":"tick"}'::jsonb,
      timeout_milliseconds := 150000)
  $job$);
  perform cron.schedule('deleteme-directory-weekly', '17 6 * * 1', $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/jobs',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-cron-token', (select decrypted_secret from vault.decrypted_secrets where name = 'jobs_cron_token')),
      body := '{"mode":"directory"}'::jsonb,
      timeout_milliseconds := 150000)
  $job$);
end $$;
