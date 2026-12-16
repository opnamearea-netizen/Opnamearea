begin;

create or replace function public.record_imei_scan(p_session_id uuid, p_imei text, p_method text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_session public.opname_sessions%rowtype;
  v_stock public.session_stock_items%rowtype;
  v_imei text;
  v_event_id uuid;
  v_scanned_at timestamptz;
  v_result text;
  v_scanned_by_name text;
begin
  if v_user_id is null then
    raise exception 'Login diperlukan untuk scan.';
  end if;

  v_imei := upper(regexp_replace(trim(coalesce(p_imei, '')), $serial_prefix$^'+$serial_prefix$, '', ''));
  v_imei := regexp_replace(v_imei, '[[:space:]-]', '', 'g');
  if v_imei !~ '^[A-Za-z0-9/*._]{8,40}$' then
    raise exception 'Format IMEI tidak valid.';
  end if;

  select * into v_session
  from public.opname_sessions
  where id = p_session_id and status = 'active';
  if not found then
    raise exception 'Sesi opname tidak aktif atau tidak ditemukan.';
  end if;
  if not public.can_access_store(v_session.store_id) then
    raise exception 'Akun tidak memiliki akses ke toko ini.';
  end if;

  select coalesce(full_name, email, v_user_id::text) into v_scanned_by_name
  from public.profiles where id = v_user_id;

  select * into v_stock
  from public.session_stock_items
  where session_id = v_session.id
    and store_id = v_session.store_id
    and upper(regexp_replace(imei, $serial_prefix$^'+$serial_prefix$, '')) = v_imei;

  if not found then
    return jsonb_build_object('result', 'unlisted', 'imei', v_imei);
  end if;

  begin
    insert into public.scan_events (session_id, store_id, imei, result, method, scanned_by, scanned_by_name)
    values (v_session.id, v_session.store_id, v_imei, 'found', p_method, v_user_id, v_scanned_by_name)
    returning id, scanned_at into v_event_id, v_scanned_at;
    v_result := 'found';
  exception when unique_violation then
    insert into public.scan_events (session_id, store_id, imei, result, method, scanned_by, scanned_by_name)
    values (v_session.id, v_session.store_id, v_imei, 'duplicate', p_method, v_user_id, v_scanned_by_name)
    returning id, scanned_at into v_event_id, v_scanned_at;
    v_result := 'duplicate';
  end;

  if v_result = 'found' then
    insert into public.imei_scans (imei, store_id, brand, device_type, scanned_by, session_id, scanned_at)
    values (v_imei, v_session.store_id, v_stock.brand, v_stock.device_type, v_user_id, v_session.id, v_scanned_at)
    on conflict (store_id, imei) do update set
      brand = excluded.brand,
      device_type = excluded.device_type,
      scanned_by = excluded.scanned_by,
      session_id = excluded.session_id,
      scanned_at = excluded.scanned_at;
  end if;

  return jsonb_build_object('result', v_result, 'event_id', v_event_id, 'imei', v_imei, 'scanned_at', v_scanned_at, 'scanned_by_name', v_scanned_by_name);
end;
$$;

revoke all on function public.record_imei_scan(uuid, text, text) from public;
grant execute on function public.record_imei_scan(uuid, text, text) to authenticated;

commit;
