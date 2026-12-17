begin;

grant select, insert, delete on public.opname_uploads to authenticated;

drop policy if exists "store leader read assigned store uploads" on public.opname_uploads;
drop policy if exists "store leader delete assigned store uploads" on public.opname_uploads;
create policy "store leader read assigned store uploads" on public.opname_uploads
  for select to authenticated using (
    public.current_user_role() = 'store_leader'
    and public.can_access_store(store_id)
  );
create policy "store leader delete assigned store uploads" on public.opname_uploads
  for delete to authenticated using (
    public.current_user_role() = 'store_leader'
    and public.can_access_store(store_id)
  );

drop policy if exists "store leader read own opname upload objects" on storage.objects;
drop policy if exists "store leader read assigned store upload objects" on storage.objects;
drop policy if exists "store leader delete assigned store upload objects" on storage.objects;
create policy "store leader read assigned store upload objects" on storage.objects
  for select to authenticated using (
    bucket_id = 'opname-uploads'
    and public.current_user_role() = 'store_leader'
    and public.can_access_store((storage.foldername(name))[1])
  );
create policy "store leader delete assigned store upload objects" on storage.objects
  for delete to authenticated using (
    bucket_id = 'opname-uploads'
    and public.current_user_role() = 'store_leader'
    and public.can_access_store((storage.foldername(name))[1])
  );

commit;
