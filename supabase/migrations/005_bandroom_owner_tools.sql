-- The person who opened the band (its earliest member) looks after it: they can remove members and
-- replace the invite link. Deleting a band also removes its files, so that lives in the bandroom-files function.
create function public.bandroom__owner(p_band uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.bandroom_members where band_id = p_band order by created_at, id limit 1
$$;
revoke execute on function public.bandroom__owner(uuid) from public, anon, authenticated;
grant execute on function public.bandroom__owner(uuid) to service_role;

create function public.bandroom_remove_member(p_token text, p_member uuid, p_target uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands; n int;
begin
  b := public.bandroom__band(p_token);
  if p_member is distinct from public.bandroom__owner(b.id) then raise exception 'owner_only'; end if;
  if p_target = p_member then raise exception 'owner_only'; end if;
  delete from public.bandroom_members where id = p_target and band_id = b.id;
  get diagnostics n = row_count;
  return n > 0;
end $$;

create function public.bandroom_new_link(p_token text, p_member uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands; v text;
begin
  b := public.bandroom__band(p_token);
  if p_member is distinct from public.bandroom__owner(b.id) then raise exception 'owner_only'; end if;
  v := translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_');
  update public.bandroom_bands set token = v where id = b.id;
  return v;
end $$;

revoke execute on function public.bandroom_remove_member(text, uuid, uuid) from public;
revoke execute on function public.bandroom_new_link(text, uuid) from public;
grant execute on function public.bandroom_remove_member(text, uuid, uuid), public.bandroom_new_link(text, uuid) to anon, authenticated;
