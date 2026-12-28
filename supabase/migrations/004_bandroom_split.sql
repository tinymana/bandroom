-- Splitting a finished recording into stems (backing tracks), done by the bandroom-split edge function.
alter table public.bandroom_takes add column split text check (split in ('working', 'done', 'failed'));
alter table public.bandroom_takes add column split_at timestamptz;

create table public.bandroom_splits (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  created_at timestamptz not null default now()
);
create index on public.bandroom_splits (band_id, created_at desc);
create index on public.bandroom_splits (created_at desc);
comment on table public.bandroom_splits is 'One row per paid stem split, for the per-band and daily caps. Written only by the bandroom-split edge function.';
alter table public.bandroom_splits enable row level security;
revoke all on public.bandroom_splits from anon, authenticated;

-- Claims a split if the caps allow it: 5 per band per 30 days, 20 a day across all bands.
create function public.bandroom_split_claim(p_token text, p_take uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands; t public.bandroom_takes; v_split uuid; v_session uuid;
begin
  b := public.bandroom__band(p_token);
  perform pg_advisory_xact_lock(hashtext('bandroom_split'));
  select * into t from public.bandroom_takes where id = p_take and band_id = b.id for update;
  if not found then raise exception 'not_found'; end if;
  if t.split = 'done' or (t.session_id is not null and t.split is null) or t.kind = 'stem' then raise exception 'already_split'; end if;
  if t.split = 'working' and t.split_at > now() - interval '8 minutes' then raise exception 'split_working'; end if;
  if t.bytes > 60000000 or coalesce(t.duration, 0) > 600 then raise exception 'split_too_long'; end if;
  if (select count(*) from public.bandroom_splits where band_id = b.id and created_at > now() - interval '30 days') >= 5 then raise exception 'split_limit'; end if;
  if (select count(*) from public.bandroom_splits where created_at > now() - interval '1 day') >= 20 then raise exception 'split_busy'; end if;
  insert into public.bandroom_splits (band_id) values (b.id) returning id into v_split;
  v_session := t.session_id;
  if v_session is null then
    insert into public.bandroom_sessions (band_id, title, song_id, status) values (b.id, t.title, t.song_id, 'done') returning id into v_session;
  end if;
  update public.bandroom_takes set split = 'working', split_at = now(), session_id = v_session where id = t.id;
  return jsonb_build_object('split_id', v_split, 'band_id', b.id, 'storage_key', b.storage_key, 'session_id', v_session,
    'path', t.path, 'mime', t.mime, 'duration', t.duration, 'song_id', t.song_id);
end $$;
revoke execute on function public.bandroom_split_claim(text, uuid) from public, anon, authenticated;
grant execute on function public.bandroom_split_claim(text, uuid) to service_role;

-- A split song's mixer shows the separated parts, not the full song on top of them.
create or replace function public.bandroom_stems(p_token text, p_session uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  b := public.bandroom__band(p_token);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'path', t.path, 'author', t.author, 'member_id', t.member_id, 'part', t.part, 'kind', t.kind,
      'start_offset', t.start_offset, 'duration', t.duration, 'bytes', t.bytes, 'peaks', t.peaks) order by (t.kind = 'take') desc, t.created_at, t.part), '[]'::jsonb)
    from public.bandroom_takes t where t.band_id = b.id and t.session_id = p_session and (t.kind = 'stem' or (t.kind = 'take' and t.split is null)));
end $$;
