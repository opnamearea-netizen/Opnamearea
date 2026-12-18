-- Jalankan seluruh SQL ini di Supabase SQL Editor.
begin;

create extension if not exists pgcrypto;
create extension if not exists pg_cron with schema pg_catalog;

create table if not exists public.stores (
  id text primary key,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  email text,
  role text not null default 'staff' check (role in ('super_admin','tsh','store_leader','staff')),
  store_id text references public.stores(id),
  created_at timestamptz not null default now()
);

alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists must_change_password boolean not null default false;

create table if not exists public.imei_scans (
  id uuid primary key default gen_random_uuid(),
  imei text not null,
  store_id text not null references public.stores(id),
  brand text,
  device_type text,
  scanned_by uuid references auth.users(id),
  session_id uuid,
  scanned_at timestamptz not null default now(),
  constraint imei_unique_per_store unique (store_id, imei)
);

alter table public.imei_scans add column if not exists session_id uuid;

create table if not exists public.stock_items (
  id uuid primary key default gen_random_uuid(),
  store_id text not null references public.stores(id),
  imei text not null,
  brand text,
  device_type text,
  updated_at timestamptz not null default now(),
  constraint stock_unique_per_store unique (store_id, imei)
);

create table if not exists public.non_imei_stock_items (
  store_id text not null references public.stores(id),
  material text not null,
  description text,
  expected_quantity numeric not null default 0 check (expected_quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (store_id, material)
);

create table if not exists public.opname_sessions (
  id uuid primary key default gen_random_uuid(),
  store_id text not null references public.stores(id),
  name text not null,
  created_by uuid not null references auth.users(id),
  status text not null default 'active' check (status in ('active','closed')),
  total_expected integer not null default 0,
  total_found integer not null default 0,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create table if not exists public.session_stock_items (
  session_id uuid not null references public.opname_sessions(id) on delete cascade,
  store_id text not null references public.stores(id),
  imei text not null,
  brand text,
  device_type text,
  primary key (session_id, imei)
);

create table if not exists public.session_non_imei_stock_items (
  session_id uuid not null references public.opname_sessions(id) on delete cascade,
  store_id text not null references public.stores(id),
  material text not null,
  description text,
  expected_quantity numeric not null check (expected_quantity >= 0),
  counted_quantity numeric check (counted_quantity >= 0),
  counted_by uuid references auth.users(id),
  counted_by_name text,
  counted_at timestamptz,
  primary key (session_id, material)
);

create table if not exists public.scan_events (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.opname_sessions(id) on delete cascade,
  store_id text not null references public.stores(id),
  imei text not null,
  result text not null check (result in ('found','duplicate','unlisted')),
  method text,
  scanned_by uuid not null references auth.users(id),
  scanned_by_name text,
  scanned_at timestamptz not null default now()
);

create table if not exists public.user_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  store_id text references public.stores(id) on delete set null,
  session_id uuid references public.opname_sessions(id) on delete set null,
  last_seen timestamptz not null default now()
);

create table if not exists public.opname_uploads (
  id uuid primary key default gen_random_uuid(),
  store_id text not null references public.stores(id) on delete restrict,
  uploaded_by uuid not null references auth.users(id) on delete restrict,
  file_name text not null check (length(file_name) between 1 and 255),
  file_extension text not null check (file_extension in ('csv','xlsx')),
  object_path text not null unique,
  file_size bigint not null check (file_size >= 0),
  retention_policy text not null default 'manual',
  expires_at timestamptz,
  uploaded_at timestamptz not null default now(),
  check (object_path = store_id || '/' || uploaded_by::text || '/' || id::text || '.' || file_extension)
);

alter table public.opname_uploads add column if not exists retention_policy text not null default 'manual';
alter table public.opname_uploads add column if not exists expires_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'opname_uploads_retention_state_check'
      and conrelid = 'public.opname_uploads'::regclass
  ) then
    alter table public.opname_uploads
      add constraint opname_uploads_retention_state_check
      check (
        retention_policy in ('manual','one_month')
        and (
          (retention_policy = 'manual' and expires_at is null)
          or (retention_policy = 'one_month' and expires_at is not null)
        )
      );
  end if;
end $$;

insert into storage.buckets (id, name, public, allowed_mime_types)
values (
  'opname-uploads',
  'opname-uploads',
  false,
  array[
    'text/csv',
    'application/csv',
    'text/comma-separated-values',
    'text/plain',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/octet-stream'
  ]
)
on conflict (id) do update
set public = false,
    allowed_mime_types = excluded.allowed_mime_types;

alter table public.scan_events add column if not exists scanned_by_name text;

update public.profiles profiles
set email = users.email
from auth.users users
where profiles.id = users.id and profiles.email is distinct from users.email;

alter table public.profiles drop constraint if exists profiles_role_check;
update public.profiles set role = 'store_leader' where role in ('admin', 'manager', 'store_admin');
update public.profiles profiles
set role = 'super_admin'
from auth.users users
where profiles.id = users.id and lower(users.email) = lower('opnamearea@gmail.com');
alter table public.profiles add constraint profiles_role_check
  check (role in ('super_admin','tsh','store_leader','staff'));

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'imei_scans_session_fk'
  ) then
    alter table public.imei_scans
      add constraint imei_scans_session_fk
      foreign key (session_id) references public.opname_sessions(id) on delete set null;
  end if;
end $$;

alter table public.stock_items enable row level security;
alter table public.opname_sessions enable row level security;
alter table public.scan_events enable row level security;
alter table public.session_stock_items enable row level security;
alter table public.non_imei_stock_items enable row level security;
alter table public.session_non_imei_stock_items enable row level security;
alter table public.user_presence enable row level security;
alter table public.opname_uploads enable row level security;

create index if not exists imei_scans_store_scanned_at_idx
  on public.imei_scans(store_id, scanned_at desc);

create index if not exists stock_items_store_imei_idx
  on public.stock_items(store_id, imei);

create index if not exists opname_sessions_store_started_idx
  on public.opname_sessions(store_id, started_at desc);

create index if not exists scan_events_session_scanned_idx
  on public.scan_events(session_id, scanned_at desc);

create index if not exists session_stock_items_store_session_idx
  on public.session_stock_items(store_id, session_id);

create index if not exists session_non_imei_stock_items_store_session_idx
  on public.session_non_imei_stock_items(store_id, session_id);

create index if not exists user_presence_last_seen_idx
  on public.user_presence(last_seen desc);

alter table public.stores enable row level security;
alter table public.profiles enable row level security;
alter table public.imei_scans enable row level security;

create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.can_access_store(target_store_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and (
        role = 'super_admin'
        or (role in ('store_leader','staff') and store_id = target_store_id)
      )
  )
$$;

revoke all on function public.current_user_role() from public;
revoke all on function public.can_access_store(text) from public;
grant execute on function public.current_user_role() to authenticated;
grant execute on function public.can_access_store(text) to authenticated;

create or replace function public.complete_password_setup()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Login diperlukan untuk menyelesaikan pergantian password.';
  end if;
  update public.profiles
  set must_change_password = false
  where id = auth.uid();
  if not found then
    raise exception 'Profil akun tidak ditemukan.';
  end if;
end;
$$;

revoke all on function public.complete_password_setup() from public;
grant execute on function public.complete_password_setup() to authenticated;

drop policy if exists "read own profile" on public.profiles;
drop policy if exists "read profiles for admin" on public.profiles;
drop policy if exists "admin insert profiles" on public.profiles;
drop policy if exists "admin update profiles" on public.profiles;
drop policy if exists "admin delete profiles" on public.profiles;
create policy "read own profile" on public.profiles
  for select to authenticated using (id = auth.uid() or public.current_user_role() = 'super_admin');
create policy "admin insert profiles" on public.profiles
  for insert to authenticated with check (public.current_user_role() = 'super_admin');
create policy "admin update profiles" on public.profiles
  for update to authenticated using (public.current_user_role() = 'super_admin')
  with check (public.current_user_role() = 'super_admin');
create policy "admin delete profiles" on public.profiles
  for delete to authenticated using (public.current_user_role() = 'super_admin');

drop policy if exists "read assigned store" on public.stores;
drop policy if exists "admin insert stores" on public.stores;
drop policy if exists "admin update stores" on public.stores;
drop policy if exists "admin delete stores" on public.stores;
create policy "read assigned store" on public.stores
  for select to authenticated using (public.can_access_store(id));
create policy "admin insert stores" on public.stores
  for insert to authenticated with check (public.current_user_role() = 'super_admin');
create policy "admin update stores" on public.stores
  for update to authenticated using (public.current_user_role() = 'super_admin')
  with check (public.current_user_role() = 'super_admin');
create policy "admin delete stores" on public.stores
  for delete to authenticated using (public.current_user_role() = 'super_admin');

drop policy if exists "read scans for assigned store" on public.imei_scans;
drop policy if exists "insert scans for assigned store" on public.imei_scans;
drop policy if exists "update scans for assigned store" on public.imei_scans;
create policy "read scans for assigned store" on public.imei_scans
  for select to authenticated using (public.can_access_store(store_id));

drop policy if exists "read stock for assigned store" on public.stock_items;
drop policy if exists "import stock for manager and admin" on public.stock_items;
drop policy if exists "update stock for manager and admin" on public.stock_items;
drop policy if exists "admin manager delete stock" on public.stock_items;
create policy "read stock for assigned store" on public.stock_items
  for select to authenticated using (public.can_access_store(store_id));
create policy "import stock for manager and admin" on public.stock_items
  for insert to authenticated with check (
    public.can_access_store(store_id)
    and public.current_user_role() in ('super_admin','store_leader')
  );
create policy "update stock for manager and admin" on public.stock_items
  for update to authenticated using (
    public.can_access_store(store_id)
    and public.current_user_role() in ('super_admin','store_leader')
  ) with check (
    public.can_access_store(store_id)
    and public.current_user_role() in ('super_admin','store_leader')
  );
create policy "admin manager delete stock" on public.stock_items
  for delete to authenticated using (
    public.can_access_store(store_id)
    and public.current_user_role() in ('super_admin','store_leader')
  );

drop policy if exists "read non imei stock for assigned store" on public.non_imei_stock_items;
drop policy if exists "import non imei stock for manager" on public.non_imei_stock_items;
drop policy if exists "update non imei stock for manager" on public.non_imei_stock_items;
drop policy if exists "delete non imei stock for manager" on public.non_imei_stock_items;
create policy "read non imei stock for assigned store" on public.non_imei_stock_items
  for select to authenticated using (public.can_access_store(store_id));
create policy "import non imei stock for manager" on public.non_imei_stock_items
  for insert to authenticated with check (
    public.can_access_store(store_id)
    and public.current_user_role() in ('super_admin','store_leader')
  );
create policy "update non imei stock for manager" on public.non_imei_stock_items
  for update to authenticated using (
    public.can_access_store(store_id)
    and public.current_user_role() in ('super_admin','store_leader')
  ) with check (
    public.can_access_store(store_id)
    and public.current_user_role() in ('super_admin','store_leader')
  );
create policy "delete non imei stock for manager" on public.non_imei_stock_items
  for delete to authenticated using (
    public.can_access_store(store_id)
    and public.current_user_role() in ('super_admin','store_leader')
  );

drop policy if exists "read sessions for assigned store" on public.opname_sessions;
drop policy if exists "start session for assigned store" on public.opname_sessions;
drop policy if exists "close own session" on public.opname_sessions;
create policy "read sessions for assigned store" on public.opname_sessions
  for select to authenticated using (public.can_access_store(store_id));
create policy "start session for assigned store" on public.opname_sessions
  for insert to authenticated with check (
    created_by = auth.uid() and public.can_access_store(store_id)
  );
create policy "close own session" on public.opname_sessions
  for update to authenticated using (
    public.can_access_store(store_id)
    and (created_by = auth.uid() or public.current_user_role() = 'super_admin')
  ) with check (
    public.can_access_store(store_id)
    and (created_by = auth.uid() or public.current_user_role() = 'super_admin')
  );

drop policy if exists "read scan events for assigned store" on public.scan_events;
drop policy if exists "insert scan events for assigned store" on public.scan_events;
create policy "read scan events for assigned store" on public.scan_events
  for select to authenticated using (public.can_access_store(store_id));
drop policy if exists "read session stock for assigned store" on public.session_stock_items;
create policy "read session stock for assigned store" on public.session_stock_items
  for select to authenticated using (public.can_access_store(store_id));
drop policy if exists "read non imei session stock for assigned store" on public.session_non_imei_stock_items;
create policy "read non imei session stock for assigned store" on public.session_non_imei_stock_items
  for select to authenticated using (public.can_access_store(store_id));
drop policy if exists "super admin read online presence" on public.user_presence;
create policy "super admin read online presence" on public.user_presence
  for select to authenticated using (public.current_user_role() = 'super_admin');

drop policy if exists "super admin read opname uploads" on public.opname_uploads;
drop policy if exists "store leader record own opname uploads" on public.opname_uploads;
drop policy if exists "super admin delete opname uploads" on public.opname_uploads;
drop policy if exists "store leader read assigned store uploads" on public.opname_uploads;
drop policy if exists "store leader delete assigned store uploads" on public.opname_uploads;
create policy "super admin read opname uploads" on public.opname_uploads
  for select to authenticated using (public.current_user_role() = 'super_admin');
create policy "store leader read assigned store uploads" on public.opname_uploads
  for select to authenticated using (
    public.current_user_role() = 'store_leader'
    and public.can_access_store(store_id)
  );
create policy "store leader record own opname uploads" on public.opname_uploads
  for insert to authenticated with check (
    uploaded_by = auth.uid()
    and public.current_user_role() = 'store_leader'
    and public.can_access_store(store_id)
    and exists (
      select 1 from storage.objects
      where bucket_id = 'opname-uploads' and name = object_path
    )
  );
create policy "super admin delete opname uploads" on public.opname_uploads
  for delete to authenticated using (public.current_user_role() = 'super_admin');
create policy "store leader delete assigned store uploads" on public.opname_uploads
  for delete to authenticated using (
    public.current_user_role() = 'store_leader'
    and public.can_access_store(store_id)
  );

drop policy if exists "store leader read own opname upload objects" on storage.objects;
drop policy if exists "store leader read assigned store upload objects" on storage.objects;
drop policy if exists "store leader upload opname objects" on storage.objects;
drop policy if exists "super admin delete opname objects" on storage.objects;
drop policy if exists "store leader delete assigned store upload objects" on storage.objects;
create policy "store leader read assigned store upload objects" on storage.objects
  for select to authenticated using (
    bucket_id = 'opname-uploads'
    and public.current_user_role() = 'store_leader'
    and public.can_access_store((storage.foldername(name))[1])
  );
create policy "store leader upload opname objects" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'opname-uploads'
    and public.current_user_role() = 'store_leader'
    and public.can_access_store((storage.foldername(name))[1])
    and (storage.foldername(name))[2] = auth.uid()::text
  );
create policy "super admin delete opname objects" on storage.objects
  for delete to authenticated using (
    bucket_id = 'opname-uploads'
    and public.current_user_role() = 'super_admin'
  );
create policy "store leader delete assigned store upload objects" on storage.objects
  for delete to authenticated using (
    bucket_id = 'opname-uploads'
    and public.current_user_role() = 'store_leader'
    and public.can_access_store((storage.foldername(name))[1])
  );

create index if not exists opname_uploads_expired_idx
  on public.opname_uploads(expires_at) where expires_at is not null;

create or replace function public.set_opname_upload_retention(
  p_upload_id uuid,
  p_retention_policy text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_upload public.opname_uploads%rowtype;
begin
  if auth.uid() is null or public.current_user_role() is distinct from 'super_admin' then
    raise exception 'Hanya Super Admin yang dapat mengubah masa simpan file.';
  end if;
  if p_retention_policy is null or p_retention_policy not in ('manual','one_month') then
    raise exception 'Pilihan retensi file tidak valid.';
  end if;

  update public.opname_uploads
  set retention_policy = p_retention_policy,
      expires_at = case
        when p_retention_policy = 'one_month' then uploaded_at + interval '1 month'
        else null
      end
  where id = p_upload_id
  returning * into v_upload;
  if not found then
    raise exception 'File unggahan tidak ditemukan.';
  end if;

  return jsonb_build_object(
    'id', v_upload.id,
    'retention_policy', v_upload.retention_policy,
    'expires_at', v_upload.expires_at
  );
end;
$$;

revoke all on function public.set_opname_upload_retention(uuid, text) from public;
grant execute on function public.set_opname_upload_retention(uuid, text) to authenticated;

grant select, insert, delete on public.opname_uploads to authenticated;
revoke all on public.opname_uploads from anon;
revoke update on public.opname_uploads from authenticated;

grant select, insert, update, delete on public.stores, public.profiles, public.stock_items, public.non_imei_stock_items, public.opname_sessions to authenticated;
grant select on public.imei_scans, public.scan_events, public.session_stock_items, public.session_non_imei_stock_items, public.user_presence to authenticated;
revoke insert, update, delete on public.imei_scans, public.scan_events, public.session_stock_items from authenticated;
revoke insert, update, delete on public.session_non_imei_stock_items from authenticated;
revoke insert, update, delete on public.user_presence from authenticated;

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

create or replace function public.record_non_imei_count(
  p_session_id uuid,
  p_material text,
  p_counted_quantity numeric
)
returns table (
  material text,
  counted_quantity numeric,
  counted_by_name text,
  counted_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_session public.opname_sessions%rowtype;
  v_counted_by_name text;
  v_updated_rows integer;
begin
  if v_user_id is null then
    raise exception 'Login diperlukan untuk mencatat hitungan.';
  end if;
  if p_counted_quantity is null or p_counted_quantity < 0 then
    raise exception 'Jumlah fisik harus berupa angka nol atau lebih.';
  end if;
  select * into v_session
  from public.opname_sessions
  where id = p_session_id and status = 'active';
  if not found then
    raise exception 'Sesi opname tidak aktif atau tidak ditemukan.';
  end if;
  if not public.can_access_store(v_session.store_id) then
    raise exception 'Akun tidak memiliki akses ke toko sesi ini.';
  end if;

  select coalesce(full_name, email, v_user_id::text) into v_counted_by_name
  from public.profiles where id = v_user_id;

  update public.session_non_imei_stock_items items
  set counted_quantity = p_counted_quantity,
      counted_by = v_user_id,
      counted_by_name = v_counted_by_name,
      counted_at = now()
  where items.session_id = v_session.id
    and items.store_id = v_session.store_id
    and items.material = trim(p_material);
  get diagnostics v_updated_rows = row_count;
  if v_updated_rows = 0 then
    raise exception 'Material tidak ditemukan dalam master data sesi ini.';
  end if;

  return query
  select items.material, items.counted_quantity, items.counted_by_name, items.counted_at
  from public.session_non_imei_stock_items items
  where items.session_id = v_session.id
    and items.store_id = v_session.store_id
    and items.material = trim(p_material);
end;
$$;

revoke all on function public.import_opname_stock(text, jsonb, jsonb) from public;
revoke all on function public.clear_opname_stock(text) from public;
revoke all on function public.get_stores_with_data_to_clear() from public;
revoke all on function public.record_non_imei_count(uuid, text, numeric) from public;
grant execute on function public.import_opname_stock(text, jsonb, jsonb) to authenticated;
grant execute on function public.clear_opname_stock(text) to authenticated;
grant execute on function public.get_stores_with_data_to_clear() to authenticated;
grant execute on function public.record_non_imei_count(uuid, text, numeric) to authenticated;

create or replace function public.update_user_presence(
  p_store_id text default null,
  p_session_id uuid default null,
  p_is_online boolean default true
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Login diperlukan untuk memperbarui status online.';
  end if;

  if not p_is_online then
    update public.user_presence
    set store_id = null, session_id = null, last_seen = now() - interval '2 minutes'
    where user_id = v_user_id;
    return;
  end if;

  if p_store_id is not null and not public.can_access_store(p_store_id) then
    raise exception 'Akun tidak memiliki akses ke toko ini.';
  end if;
  if p_session_id is not null then
    if p_store_id is null or not exists (
      select 1 from public.opname_sessions
      where id = p_session_id and store_id = p_store_id and status = 'active'
    ) then
      raise exception 'Sesi opname tidak aktif atau bukan milik toko yang dipilih.';
    end if;
  end if;

  insert into public.user_presence (user_id, store_id, session_id, last_seen)
  values (v_user_id, p_store_id, p_session_id, now())
  on conflict (user_id) do update set
    store_id = excluded.store_id,
    session_id = excluded.session_id,
    last_seen = excluded.last_seen;
end;
$$;

create or replace function public.get_online_users()
returns table (
  user_id uuid,
  full_name text,
  email text,
  role text,
  store_name text,
  session_name text,
  last_seen timestamptz,
  is_doing_opname boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if public.current_user_role() <> 'super_admin' then
    raise exception 'Hanya Super Admin yang dapat melihat akun online.';
  end if;

  return query
  select profiles.id,
    profiles.full_name,
    profiles.email,
    profiles.role,
    stores.name,
    sessions.name,
    presence.last_seen,
    coalesce(sessions.status = 'active', false)
  from public.user_presence presence
  join public.profiles profiles on profiles.id = presence.user_id
  left join public.stores stores on stores.id = presence.store_id
  left join public.opname_sessions sessions
    on sessions.id = presence.session_id and sessions.status = 'active'
  where presence.last_seen >= now() - interval '90 seconds'
  order by coalesce(sessions.status = 'active', false) desc, presence.last_seen desc;
end;
$$;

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

revoke all on function public.update_user_presence(text, uuid, boolean) from public;
revoke all on function public.get_online_users() from public;
revoke all on function public.get_store_so_overview() from public;
revoke all on function public.get_store_so_history() from public;
grant execute on function public.update_user_presence(text, uuid, boolean) to authenticated;
grant execute on function public.get_online_users() to authenticated;
grant execute on function public.get_store_so_overview() to authenticated;
grant execute on function public.get_store_so_history() to authenticated;

insert into public.profiles (id, full_name, email, role)
select id, raw_user_meta_data ->> 'full_name', email, 'staff'
from auth.users
on conflict (id) do update set
  full_name = coalesce(profiles.full_name, excluded.full_name),
  email = excluded.email;

update public.scan_events events
set scanned_by_name = coalesce(profiles.full_name, profiles.email, events.scanned_by::text)
from public.profiles profiles
where events.scanned_by = profiles.id and events.scanned_by_name is null;

create or replace function public.create_profile_for_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, full_name, email, role)
  values (new.id, new.raw_user_meta_data ->> 'full_name', new.email, 'staff')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists create_profile_after_signup on auth.users;
create trigger create_profile_after_signup
  after insert on auth.users
  for each row execute function public.create_profile_for_new_auth_user();

update public.scan_events
set imei = upper(regexp_replace(trim(imei), '[[:space:]-]', '', 'g'));

with ranked_found_events as (
  select id, row_number() over (partition by session_id, imei order by scanned_at, id) as event_number
  from public.scan_events
  where result = 'found'
)
update public.scan_events events
set result = 'duplicate'
from ranked_found_events ranked
where events.id = ranked.id and ranked.event_number > 1;

create unique index if not exists scan_events_one_found_per_session_imei
  on public.scan_events(session_id, imei) where result = 'found';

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
  v_stock_matches integer;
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
    raise exception 'Akun tidak memiliki akses ke toko sesi ini.';
  end if;

  select coalesce(full_name, email, v_user_id::text) into v_scanned_by_name
  from public.profiles where id = v_user_id;

  select * into v_stock
  from public.session_stock_items
  where session_id = v_session.id
    and store_id = v_session.store_id
    and upper(regexp_replace(regexp_replace(trim(imei), $serial_prefix$^'+$serial_prefix$, ''), '[[:space:]-]', '', 'g')) = v_imei;

  if not found then
    if v_imei !~ '^[0-9]+$' then
      return jsonb_build_object('result', 'unlisted', 'imei', v_imei);
    end if;

    select count(*) into v_stock_matches
    from public.session_stock_items
    where session_id = v_session.id
      and store_id = v_session.store_id
      and upper(regexp_replace(regexp_replace(trim(imei), $serial_prefix$^'+$serial_prefix$, ''), '[[:space:]-]', '', 'g')) ~ '^[0-9]+$'
      and coalesce(nullif(ltrim(upper(regexp_replace(regexp_replace(trim(imei), $serial_prefix$^'+$serial_prefix$, ''), '[[:space:]-]', '', 'g')), '0'), ''), '0')
        = coalesce(nullif(ltrim(v_imei, '0'), ''), '0');

    if v_stock_matches = 0 then
      return jsonb_build_object('result', 'unlisted', 'imei', v_imei);
    end if;
    if v_stock_matches > 1 then
      return jsonb_build_object('result', 'ambiguous', 'imei', v_imei);
    end if;

    select * into v_stock
    from public.session_stock_items
    where session_id = v_session.id
      and store_id = v_session.store_id
      and upper(regexp_replace(regexp_replace(trim(imei), $serial_prefix$^'+$serial_prefix$, ''), '[[:space:]-]', '', 'g')) ~ '^[0-9]+$'
      and coalesce(nullif(ltrim(upper(regexp_replace(regexp_replace(trim(imei), $serial_prefix$^'+$serial_prefix$, ''), '[[:space:]-]', '', 'g')), '0'), ''), '0')
        = coalesce(nullif(ltrim(v_imei, '0'), ''), '0');
  end if;
  v_imei := upper(regexp_replace(regexp_replace(trim(v_stock.imei), $serial_prefix$^'+$serial_prefix$, ''), '[[:space:]-]', '', 'g'));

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

create or replace function public.start_opname_session(p_store_id text, p_name text)
returns setof public.opname_sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_session public.opname_sessions%rowtype;
  v_expected integer;
begin
  if auth.uid() is null then
    raise exception 'Login diperlukan untuk memulai sesi.';
  end if;
  if not public.can_access_store(p_store_id) then
    raise exception 'Akun tidak memiliki akses ke toko ini.';
  end if;
  if public.current_user_role() is distinct from 'store_leader' then
    raise exception 'Hanya Store Leader yang dapat memulai sesi opname.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_store_id, 0));
  select * into v_session
  from public.opname_sessions
  where store_id = p_store_id and status = 'active'
  order by started_at desc
  limit 1
  for update;
  if found then
    return next v_session;
    return;
  end if;

  insert into public.opname_sessions (store_id, name, created_by, status)
  values (p_store_id, coalesce(nullif(trim(p_name), ''), 'Stock Opname'), auth.uid(), 'active')
  returning * into v_session;

  insert into public.session_stock_items (session_id, store_id, imei, brand, device_type)
  select v_session.id, stock.store_id, stock.imei, stock.brand, stock.device_type
  from public.stock_items stock
  where stock.store_id = p_store_id;
  get diagnostics v_expected = row_count;

  update public.opname_sessions
  set total_expected = v_expected
  where id = v_session.id
  returning * into v_session;

  insert into public.session_non_imei_stock_items (
    session_id, store_id, material, description, expected_quantity
  )
  select v_session.id, stock.store_id, stock.material, stock.description, stock.expected_quantity
  from public.non_imei_stock_items stock
  where stock.store_id = p_store_id;

  return next v_session;
end;
$$;

revoke all on function public.start_opname_session(text, text) from public;
grant execute on function public.start_opname_session(text, text) to authenticated;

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
    and sessions.started_at <= now() - interval '12 months';

  delete from public.opname_sessions
  where started_at <= now() - interval '12 months';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.purge_expired_opname_sessions() from public, anon, authenticated;

insert into public.session_stock_items (session_id, store_id, imei, brand, device_type)
select sessions.id, stock.store_id, stock.imei, stock.brand, stock.device_type
from public.opname_sessions sessions
join public.stock_items stock on stock.store_id = sessions.store_id
on conflict (session_id, imei) do nothing;

create or replace view public.stock_opname_report with (security_invoker = true) as
with latest_closed_session as (
  select distinct on (store_id) store_id, id
  from public.opname_sessions
  where status = 'closed'
  order by store_id, started_at desc, id desc
)
select
  stores.id as store_id,
  stores.name as store_name,
  coalesce(stock.brand, '-') as brand,
  coalesce(stock.device_type, '-') as device_type,
  count(stock.imei)::integer as total_expected,
  count(stock.imei) filter (
    where exists (
      select 1 from public.scan_events events
      where events.session_id = latest_closed_session.id
        and events.store_id = stores.id
        and upper(regexp_replace(events.imei, $serial_prefix$^'+$serial_prefix$, ''))
          = upper(regexp_replace(stock.imei, $serial_prefix$^'+$serial_prefix$, ''))
        and events.result = 'found'
    )
  )::integer as total_found,
  (
    count(stock.imei) - count(stock.imei) filter (
      where exists (
        select 1 from public.scan_events events
        where events.session_id = latest_closed_session.id
          and events.store_id = stores.id
          and upper(regexp_replace(events.imei, $serial_prefix$^'+$serial_prefix$, ''))
            = upper(regexp_replace(stock.imei, $serial_prefix$^'+$serial_prefix$, ''))
          and events.result = 'found'
      )
    )
  )::integer as total_missing
from public.stores stores
join latest_closed_session on latest_closed_session.store_id = stores.id
left join public.session_stock_items stock
  on stock.store_id = stores.id and stock.session_id = latest_closed_session.id
group by stores.id, stores.name, latest_closed_session.id, stock.brand, stock.device_type;

grant select on public.stock_opname_report to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'scan_events'
    ) then
      alter publication supabase_realtime add table public.scan_events;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'imei_scans'
    ) then
      alter publication supabase_realtime add table public.imei_scans;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'session_non_imei_stock_items'
    ) then
      alter publication supabase_realtime add table public.session_non_imei_stock_items;
    end if;
  end if;
end $$;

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

notify pgrst, 'reload schema';

commit;
