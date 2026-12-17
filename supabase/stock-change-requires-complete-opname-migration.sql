begin;

create or replace function public.require_complete_store_opname(p_store_id text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1
    from public.opname_sessions sessions
    where sessions.store_id = p_store_id
      and (
        sessions.status <> 'closed'
        or exists (
          select 1
          from public.session_stock_items expected
          where expected.session_id = sessions.id
            and not exists (
              select 1
              from public.scan_events found
              where found.session_id = sessions.id
                and found.result = 'found'
                and upper(regexp_replace(regexp_replace(trim(found.imei), $serial_prefix$^'+$serial_prefix$, ''), '[[:space:]-]', '', 'g'))
                  = upper(regexp_replace(regexp_replace(trim(expected.imei), $serial_prefix$^'+$serial_prefix$, ''), '[[:space:]-]', '', 'g'))
            )
        )
        or exists (
          select 1
          from public.session_non_imei_stock_items items
          where items.session_id = sessions.id
            and (items.counted_quantity is null or items.counted_quantity < items.expected_quantity)
        )
      )
  ) then
    raise exception 'Selesaikan semua opname sebelumnya hingga 100% sebelum memasukkan file baru atau menghapus master stok.';
  end if;
end;
$$;

revoke all on function public.require_complete_store_opname(text) from public;

create or replace function public.import_opname_stock(
  p_store_id text,
  p_imei_items jsonb,
  p_non_imei_items jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or public.current_user_role() <> 'store_leader' then
    raise exception 'Hanya Store Leader yang dapat mengimpor stok.';
  end if;
  if not public.can_access_store(p_store_id) then
    raise exception 'Akun tidak memiliki akses ke toko ini.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_store_id, 0));
  if exists (
    select 1 from public.opname_sessions
    where store_id = p_store_id and status = 'active'
  ) then
    raise exception 'Tutup sesi opname aktif sebelum memperbarui stok sistem.';
  end if;
  perform public.require_complete_store_opname(p_store_id);

  if jsonb_typeof(coalesce(p_imei_items, '[]'::jsonb)) <> 'array'
    or jsonb_typeof(coalesce(p_non_imei_items, '[]'::jsonb)) <> 'array' then
    raise exception 'Format data stok tidak valid.';
  end if;
  if jsonb_array_length(coalesce(p_imei_items, '[]'::jsonb)) = 0
    and jsonb_array_length(coalesce(p_non_imei_items, '[]'::jsonb)) = 0 then
    raise exception 'File tidak berisi data stok yang dapat diimpor.';
  end if;

  delete from public.stock_items where store_id = p_store_id;
  delete from public.non_imei_stock_items where store_id = p_store_id;

  insert into public.stock_items (store_id, imei, brand, device_type)
  select p_store_id, upper(trim(items.imei)), nullif(trim(items.brand), ''), nullif(trim(items.device_type), '')
  from jsonb_to_recordset(coalesce(p_imei_items, '[]'::jsonb))
    as items(imei text, brand text, device_type text)
  where nullif(trim(items.imei), '') is not null
  on conflict (store_id, imei) do update set
    brand = excluded.brand,
    device_type = excluded.device_type,
    updated_at = now();

  insert into public.non_imei_stock_items (store_id, material, description, expected_quantity)
  select p_store_id, trim(items.material), nullif(trim(items.description), ''), items.expected_quantity
  from jsonb_to_recordset(coalesce(p_non_imei_items, '[]'::jsonb))
    as items(material text, description text, expected_quantity numeric)
  where nullif(trim(items.material), '') is not null
  on conflict (store_id, material) do update set
    description = excluded.description,
    expected_quantity = excluded.expected_quantity,
    updated_at = now();
end;
$$;

revoke all on function public.import_opname_stock(text, jsonb, jsonb) from public;
grant execute on function public.import_opname_stock(text, jsonb, jsonb) to authenticated;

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
  if auth.uid() is null or public.current_user_role() is distinct from 'store_leader' then
    raise exception 'Hanya Store Leader yang dapat menghapus master stok.';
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
