begin;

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

alter table public.opname_uploads enable row level security;

drop policy if exists "super admin read opname uploads" on public.opname_uploads;
drop policy if exists "store leader record own opname uploads" on public.opname_uploads;
drop policy if exists "super admin delete opname uploads" on public.opname_uploads;
create policy "super admin read opname uploads" on public.opname_uploads
  for select to authenticated using (public.current_user_role() = 'super_admin');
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

drop policy if exists "store leader read own opname upload objects" on storage.objects;
drop policy if exists "store leader upload opname objects" on storage.objects;
drop policy if exists "super admin delete opname objects" on storage.objects;
create policy "store leader read own opname upload objects" on storage.objects
  for select to authenticated using (
    bucket_id = 'opname-uploads'
    and public.current_user_role() = 'store_leader'
    and public.can_access_store((storage.foldername(name))[1])
    and (storage.foldername(name))[2] = auth.uid()::text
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

commit;
