begin;

create extension if not exists pg_cron with schema pg_catalog;

create or replace function public.resume_opname_session(p_session_id uuid)
returns setof public.opname_sessions
 language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_session public.opname_sessions%rowtype;
  v_expected integer;
  v_found integer;
begin
  if auth.uid() is null then
    raise exception 'Login diperlukan untuk melanjutkan sesi.';
  end if;
  if public.current_user_role() is distinct from 'store_leader' then
    raise exception 'Hanya Store Leader yang dapat melanjutkan sesi.';
  end if;

  select * into v_session
  from public.opname_sessions
  where id = p_session_id and status = 'closed'
  for update;
  if not found then
    raise exception 'Sesi tertutup tidak ditemukan.';
  end if;
  if not public.can_access_store(v_session.store_id) then
    raise exception 'Akun tidak memiliki akses ke toko sesi ini.';
  end if;
  if v_session.started_at <= now() - interval '1 month' then
    raise exception 'Masa penyimpanan sesi sudah berakhir.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_session.store_id, 0));
  if exists (
    select 1 from public.opname_sessions
    where store_id = v_session.store_id and status = 'active'
  ) then
    raise exception 'Masih ada sesi aktif di toko ini. Tutup sesi tersebut sebelum melanjutkan riwayat.';
  end if;

  select count(*)::integer into v_expected
  from public.session_stock_items where session_id = v_session.id;
  select count(*)::integer into v_found
  from public.scan_events where session_id = v_session.id and result = 'found';

  if v_expected <= v_found and not exists (
    select 1 from public.session_non_imei_stock_items
    where session_id = v_session.id
      and (counted_quantity is null or counted_quantity < expected_quantity)
  ) then
    raise exception 'Sesi ini sudah lengkap dan tidak perlu dilanjutkan.';
  end if;

  update public.opname_sessions
  set status = 'active',
      ended_at = null,
      total_expected = v_expected,
      total_found = v_found
  where id = v_session.id
  returning * into v_session;

  return next v_session;
end;
$$;

revoke all on function public.resume_opname_session(uuid) from public;
grant execute on function public.resume_opname_session(uuid) to authenticated;

create or replace function public.delete_opname_session(p_session_id uuid)
returns void
 language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or public.current_user_role() is distinct from 'super_admin' then
    raise exception 'Hanya Super Admin yang dapat menghapus sesi opname.';
  end if;

  delete from public.imei_scans where session_id = p_session_id;
  delete from public.opname_sessions where id = p_session_id;
  if not found then
    raise exception 'Sesi opname tidak ditemukan.';
  end if;
end;
$$;

revoke all on function public.delete_opname_session(uuid) from public;
grant execute on function public.delete_opname_session(uuid) to authenticated;

create or replace function public.purge_expired_opname_sessions()
returns integer
 language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer;
begin
  delete from public.imei_scans scans
  using public.opname_sessions sessions
  where scans.session_id = sessions.id
    and sessions.started_at <= now() - interval '1 month';

  delete from public.opname_sessions
  where started_at <= now() - interval '1 month';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.purge_expired_opname_sessions() from public, anon, authenticated;

do $$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id
  from cron.job
  where jobname = 'delete-expired-opname-sessions';
  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;
  perform cron.schedule(
    'delete-expired-opname-sessions',
    '0 3 * * *',
    'select public.purge_expired_opname_sessions();'
  );
end $$;

commit;
