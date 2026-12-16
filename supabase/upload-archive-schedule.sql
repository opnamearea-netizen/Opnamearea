-- Sebelum menjalankan skrip ini, simpan dua secret di Supabase Vault:
-- project_url = https://dlignzoahzlpudncotex.supabase.co
-- service_role_key = service_role key project (jangan masukkan ke Git atau aplikasi web)

begin;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'project_url')
    or not exists (select 1 from vault.decrypted_secrets where name = 'service_role_key') then
    raise exception 'Tambahkan secret project_url dan service_role_key ke Supabase Vault terlebih dahulu.';
  end if;
end $$;

do $$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id
  from cron.job
  where jobname = 'delete-expired-opname-uploads';
  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;

  perform cron.schedule(
    'delete-expired-opname-uploads',
    '0 3 * * *',
    $job$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
          || '/functions/v1/purge-opname-uploads',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key'),
          'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key')
        ),
        body := '{}'::jsonb
      );
    $job$
  );
end $$;

commit;
