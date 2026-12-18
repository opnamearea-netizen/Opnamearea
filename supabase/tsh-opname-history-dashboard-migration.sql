begin;

drop function if exists public.get_store_so_history();
create function public.get_store_so_history()
returns table (
  session_id uuid,
  store_id text,
  store_name text,
  session_name text,
  status text,
  started_at timestamptz,
  ended_at timestamptz,
  total_expected numeric,
  total_found numeric,
  total_missing numeric,
  total_surplus numeric,
  total_uncounted_non_imei numeric
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if public.current_user_role() is distinct from 'super_admin'
    and public.current_user_role() is distinct from 'tsh' then
    raise exception 'Hanya Super Admin atau TSH yang dapat melihat riwayat seluruh sesi.';
  end if;

  return query
  with session_counts as (
    select events.session_id,
      count(*) filter (where events.result = 'found')::numeric as total_found
    from public.scan_events events
    group by events.session_id
  ),
  snapshot_counts as (
    select items.session_id,
      count(*)::numeric as total_expected
    from public.session_stock_items items
    group by items.session_id
  ),
  non_imei_counts as (
    select items.session_id,
      sum(items.expected_quantity) as total_expected,
      sum(items.counted_quantity) filter (where items.counted_quantity is not null) as total_found,
      sum(greatest(items.expected_quantity - items.counted_quantity, 0))
        filter (where items.counted_quantity is not null) as total_missing,
      sum(greatest(items.counted_quantity - items.expected_quantity, 0))
        filter (where items.counted_quantity is not null) as total_surplus,
      count(*) filter (where items.counted_quantity is null)::numeric as total_uncounted
    from public.session_non_imei_stock_items items
    group by items.session_id
  )
  select sessions.id,
    sessions.store_id,
    stores.name,
    sessions.name,
    sessions.status,
    sessions.started_at,
    sessions.ended_at,
    coalesce(snapshot.total_expected, sessions.total_expected, 0)::numeric
      + coalesce(non_imei.total_expected, 0),
    coalesce(counts.total_found, 0) + coalesce(non_imei.total_found, 0),
    greatest(
      coalesce(snapshot.total_expected, sessions.total_expected, 0) - coalesce(counts.total_found, 0),
      0
    )::numeric + coalesce(non_imei.total_missing, 0),
    coalesce(non_imei.total_surplus, 0),
    coalesce(non_imei.total_uncounted, 0)
  from public.opname_sessions sessions
  join public.stores stores on stores.id = sessions.store_id
  left join session_counts counts on counts.session_id = sessions.id
  left join snapshot_counts snapshot on snapshot.session_id = sessions.id
  left join non_imei_counts non_imei on non_imei.session_id = sessions.id
  order by sessions.started_at desc, stores.name, sessions.id desc;
end;
$$;

revoke all on function public.get_store_so_history() from public;
grant execute on function public.get_store_so_history() to authenticated;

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
    and sessions.started_at <= now() - interval '12 months';

  delete from public.opname_sessions
  where started_at <= now() - interval '12 months';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.purge_expired_opname_sessions() from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
