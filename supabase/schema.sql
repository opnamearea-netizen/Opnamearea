-- Jalankan seluruh SQL ini di Supabase SQL Editor.
create extension if not exists pgcrypto;

create table if not exists public.stores (
  id text primary key,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  role text not null default 'staff' check (role in ('admin','manager','staff')),
  store_id text references public.stores(id),
  created_at timestamptz not null default now()
);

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

create table if not exists public.scan_events (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.opname_sessions(id) on delete cascade,
  store_id text not null references public.stores(id),
  imei text not null,
  result text not null check (result in ('found','duplicate','unlisted')),
  method text,
  scanned_by uuid not null references auth.users(id),
  scanned_at timestamptz not null default now()
);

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

create index if not exists imei_scans_store_scanned_at_idx
  on public.imei_scans(store_id, scanned_at desc);

create index if not exists stock_items_store_imei_idx
  on public.stock_items(store_id, imei);

create index if not exists opname_sessions_store_started_idx
  on public.opname_sessions(store_id, started_at desc);

create index if not exists scan_events_session_scanned_idx
  on public.scan_events(session_id, scanned_at desc);

alter table public.stores enable row level security;
alter table public.profiles enable row level security;
alter table public.imei_scans enable row level security;

-- Profil: pengguna hanya dapat membaca profilnya sendiri.
create policy "read own profile" on public.profiles
  for select to authenticated using (id = auth.uid());

-- Pengguna hanya dapat melihat toko yang ditetapkan di profilnya.
create policy "read assigned store" on public.stores
  for select to authenticated using (
    id in (select store_id from public.profiles where id = auth.uid())
  );

-- Data scan hanya dapat dibaca/ditambah pada toko yang ditetapkan di profil.
create policy "read scans for assigned store" on public.imei_scans
  for select to authenticated using (
    store_id in (select store_id from public.profiles where id = auth.uid())
  );

create policy "insert scans for assigned store" on public.imei_scans
  for insert to authenticated with check (
    scanned_by = auth.uid()
    and store_id in (select store_id from public.profiles where id = auth.uid())
  );

create policy "update scans for assigned store" on public.imei_scans
  for update to authenticated using (
    store_id in (select store_id from public.profiles where id = auth.uid())
  ) with check (
    scanned_by = auth.uid()
    and store_id in (select store_id from public.profiles where id = auth.uid())
  );

create policy "read stock for assigned store" on public.stock_items
  for select to authenticated using (
    store_id in (select store_id from public.profiles where id = auth.uid())
  );

create policy "import stock for manager and admin" on public.stock_items
  for insert to authenticated with check (
    store_id in (select store_id from public.profiles where id = auth.uid())
    and exists (select 1 from public.profiles where id = auth.uid() and role in ('admin','manager'))
  );

create policy "update stock for manager and admin" on public.stock_items
  for update to authenticated using (
    store_id in (select store_id from public.profiles where id = auth.uid())
    and exists (select 1 from public.profiles where id = auth.uid() and role in ('admin','manager'))
  );

create policy "read sessions for assigned store" on public.opname_sessions
  for select to authenticated using (
    store_id in (select store_id from public.profiles where id = auth.uid())
  );

create policy "start session for assigned store" on public.opname_sessions
  for insert to authenticated with check (
    created_by = auth.uid()
    and store_id in (select store_id from public.profiles where id = auth.uid())
  );

create policy "close own session" on public.opname_sessions
  for update to authenticated using (
    created_by = auth.uid()
    and store_id in (select store_id from public.profiles where id = auth.uid())
  );

create policy "read scan events for assigned store" on public.scan_events
  for select to authenticated using (
    store_id in (select store_id from public.profiles where id = auth.uid())
  );

create policy "insert scan events for assigned store" on public.scan_events
  for insert to authenticated with check (
    scanned_by = auth.uid()
    and store_id in (select store_id from public.profiles where id = auth.uid())
  );

-- Aktifkan Realtime untuk tabel scan.
alter publication supabase_realtime add table public.imei_scans;

-- Contoh data toko (ubah sesuai kebutuhan):
insert into public.stores (id, name) values
  ('JKT001', 'Toko Jakarta 001')
on conflict (id) do nothing;

-- Setelah membuat akun melalui aplikasi, admin perlu mengisi profil pengguna:
-- insert into public.profiles (id, full_name, role, store_id)
-- select id, 'Nama Staff', 'staff', 'JKT001'
-- from auth.users where email = 'email-staff@contoh.com';
