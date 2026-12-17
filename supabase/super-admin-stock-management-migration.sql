begin;

create or replace function public.clear_opname_stock(p_store_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_imei_deleted integer;
  v_non_imei_deleted integer;
begin
  if auth.uid() is null or (
    public.current_user_role() is distinct from 'store_leader'
    and public.current_user_role() is distinct from 'super_admin'
  ) then
    raise exception 'Hanya Store Leader atau Super Admin yang dapat menghapus master stok.';
  end if;
  if not public.can_access_store(p_store_id) then
    raise exception 'Akun tidak memiliki akses ke toko ini.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_store_id, 0));
  if exists (
    select 1 from public.opname_sessions
    where store_id = p_store_id and status = 'active'
  ) then
    raise exception 'Tutup sesi opname aktif sebelum menghapus master stok.';
  end if;
  perform public.require_complete_store_opname(p_store_id);

  delete from public.stock_items where store_id = p_store_id;
  get diagnostics v_imei_deleted = row_count;
  delete from public.non_imei_stock_items where store_id = p_store_id;
  get diagnostics v_non_imei_deleted = row_count;

  return jsonb_build_object(
    'imei_deleted', v_imei_deleted,
    'non_imei_deleted', v_non_imei_deleted
  );
end;
$$;

revoke all on function public.clear_opname_stock(text) from public;
grant execute on function public.clear_opname_stock(text) to authenticated;

commit;
