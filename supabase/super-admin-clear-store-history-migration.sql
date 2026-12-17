begin;

create or replace function public.clear_opname_stock(p_store_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.current_user_role();
  v_imei_deleted integer;
  v_non_imei_deleted integer;
  v_sessions_deleted integer := 0;
  v_imei_scans_deleted integer := 0;
  v_uploads_deleted integer := 0;
begin
  if auth.uid() is null or (
    v_role is distinct from 'store_leader'
    and v_role is distinct from 'super_admin'
  ) then
    raise exception 'Hanya Store Leader atau Super Admin yang dapat menghapus master stok.';
  end if;
  if not public.can_access_store(p_store_id) then
    raise exception 'Akun tidak memiliki akses ke toko ini.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_store_id, 0));
  if v_role = 'store_leader' then
    if exists (
      select 1 from public.opname_sessions
      where store_id = p_store_id and status = 'active'
    ) then
      raise exception 'Tutup sesi opname aktif sebelum menghapus master stok.';
    end if;
    perform public.require_complete_store_opname(p_store_id);
  else
    delete from public.imei_scans where store_id = p_store_id;
    get diagnostics v_imei_scans_deleted = row_count;
    delete from public.opname_sessions where store_id = p_store_id;
    get diagnostics v_sessions_deleted = row_count;
    delete from public.opname_uploads where store_id = p_store_id;
    get diagnostics v_uploads_deleted = row_count;
  end if;

  delete from public.stock_items where store_id = p_store_id;
  get diagnostics v_imei_deleted = row_count;
  delete from public.non_imei_stock_items where store_id = p_store_id;
  get diagnostics v_non_imei_deleted = row_count;

  return jsonb_build_object(
    'imei_deleted', v_imei_deleted,
    'non_imei_deleted', v_non_imei_deleted,
    'sessions_deleted', v_sessions_deleted,
    'imei_scan_results_deleted', v_imei_scans_deleted,
    'uploads_deleted', v_uploads_deleted
  );
end;
$$;

drop function if exists public.get_stores_with_master_stock();

create or replace function public.get_stores_with_data_to_clear()
returns table (store_id text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or public.current_user_role() is distinct from 'super_admin' then
    raise exception 'Hanya Super Admin yang dapat melihat daftar toko dengan data untuk dihapus.';
  end if;

  return query
  select stock.store_id from (
    select items.store_id from public.stock_items items
    union
    select items.store_id from public.non_imei_stock_items items
    union
    select sessions.store_id from public.opname_sessions sessions
    union
    select uploads.store_id from public.opname_uploads uploads
  ) stock
  order by stock.store_id;
end;
$$;

revoke all on function public.clear_opname_stock(text) from public;
revoke all on function public.get_stores_with_data_to_clear() from public;
grant execute on function public.clear_opname_stock(text) to authenticated;
grant execute on function public.get_stores_with_data_to_clear() to authenticated;

notify pgrst, 'reload schema';

commit;
