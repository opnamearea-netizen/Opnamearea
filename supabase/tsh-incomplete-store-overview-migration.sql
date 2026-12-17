begin;

drop function if exists public.get_store_so_overview();
create function public.get_store_so_overview()
returns table (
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
    raise exception 'Hanya Super Admin atau TSH yang dapat melihat ringkasan seluruh toko.';
  end if;

  return query
  with latest_sessions as (
    select distinct on (sessions.store_id)
      sessions.store_id,
      sessions.id,
      sessions.name,
      sessions.status,
      sessions.started_at,
      sessions.ended_at,
      sessions.total_expected
    from public.opname_sessions sessions
    order by sessions.store_id, sessions.started_at desc, sessions.id desc
  ),
  session_counts as (
    select events.session_id,
      count(*) filter (where events.result = 'found')::numeric as total_found
    from public.scan_events events
    group by events.session_id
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
  select stores.id,
    stores.name,
    latest.name,
    coalesce(latest.status, 'not_started'),
    latest.started_at,
    latest.ended_at,
    coalesce(snapshot.total_expected, latest.total_expected, 0)::numeric
      + coalesce(non_imei.total_expected, 0),
    coalesce(counts.total_found, 0)::numeric + coalesce(non_imei.total_found, 0),
    greatest(
      coalesce(snapshot.total_expected, latest.total_expected, 0) - coalesce(counts.total_found, 0),
      0
    )::numeric + coalesce(non_imei.total_missing, 0),
    coalesce(non_imei.total_surplus, 0),
    coalesce(non_imei.total_uncounted, 0)
  from public.stores stores
  left join latest_sessions latest on latest.store_id = stores.id
  left join session_counts counts on counts.session_id = latest.id
  left join lateral (
    select count(*)::integer as total_expected
    from public.session_stock_items snapshot_items
    where snapshot_items.session_id = latest.id
  ) snapshot on true
  left join non_imei_counts non_imei on non_imei.session_id = latest.id
  order by stores.name;
end;
$$;

revoke all on function public.get_store_so_overview() from public;
grant execute on function public.get_store_so_overview() to authenticated;

commit;
