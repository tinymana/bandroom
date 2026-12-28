-- Bandroom band sessions: everyone opens the same session, one person hits record,
-- and each phone's recording is kept as a stem of one shared take.

create table public.bandroom_sessions (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  song_id uuid references public.bandroom_songs on delete set null,
  status text not null default 'lobby' check (status in ('lobby', 'recording', 'done')),
  host_id uuid references public.bandroom_members on delete set null,
  started_at timestamptz,
  stopped_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.bandroom_sessions (band_id, created_at desc);
create index on public.bandroom_sessions (song_id);
create index on public.bandroom_sessions (host_id);
comment on table public.bandroom_sessions is 'Bandroom band sessions: several phones recording the same performance. Access only via bandroom_* functions.';

create table public.bandroom_session_members (
  session_id uuid not null references public.bandroom_sessions on delete cascade,
  member_id uuid not null references public.bandroom_members on delete cascade,
  part text check (char_length(part) <= 40),
  state text not null default 'ready' check (state in ('ready', 'recording', 'uploading', 'saved', 'failed')),
  seen_at timestamptz not null default now(),
  primary key (session_id, member_id)
);
create index on public.bandroom_session_members (member_id);
comment on table public.bandroom_session_members is 'Who is in a Bandroom session and what their phone is doing. Access only via bandroom_* functions.';

alter table public.bandroom_takes add column session_id uuid references public.bandroom_sessions on delete set null;
alter table public.bandroom_takes add column part text check (char_length(part) <= 40);
alter table public.bandroom_takes add column start_offset numeric; -- seconds from the session's started_at to this recording's first sample
alter table public.bandroom_takes drop constraint bandroom_takes_kind_check;
alter table public.bandroom_takes add constraint bandroom_takes_kind_check check (kind in ('take', 'memo', 'stem'));
create index on public.bandroom_takes (session_id);

alter table public.bandroom_sessions enable row level security;
alter table public.bandroom_session_members enable row level security;
revoke all on public.bandroom_sessions, public.bandroom_session_members from anon, authenticated;

-- One call does everything a phone in a session needs, and always returns the session as it now stands.
create function public.bandroom_session(p_token text, p_member uuid, p_action text, p_session uuid default null, p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands; m public.bandroom_members; s public.bandroom_sessions; v_song uuid;
begin
  b := public.bandroom__band(p_token);
  select * into m from public.bandroom_members where id = p_member and band_id = b.id;
  if not found then raise exception 'member_not_found'; end if;

  if p_action = 'open' then
    -- join the band's open lobby if there is one, otherwise start a new session
    perform pg_advisory_xact_lock(hashtext(b.id::text));
    select * into s from public.bandroom_sessions where band_id = b.id and status = 'lobby' and created_at > now() - interval '3 hours'
      and exists (select 1 from public.bandroom_session_members x where x.session_id = bandroom_sessions.id and x.seen_at > now() - interval '40 seconds')
      order by created_at desc limit 1;
    if not found then
      select id into v_song from public.bandroom_songs where id = nullif(p_data ->> 'song_id', '')::uuid and band_id = b.id;
      insert into public.bandroom_sessions (band_id, title, song_id, host_id)
      values (b.id, coalesce(nullif(left(btrim(coalesce(p_data ->> 'title', '')), 120), ''), 'Band session'), v_song, m.id) returning * into s;
    end if;
  else
    select * into s from public.bandroom_sessions where id = p_session and band_id = b.id;
    if not found then raise exception 'not_found'; end if;
  end if;

  if p_action = 'leave' then
    delete from public.bandroom_session_members where session_id = s.id and member_id = m.id and state = 'ready';
  else
    insert into public.bandroom_session_members (session_id, member_id, part, state)
    values (s.id, m.id, coalesce(nullif(left(btrim(coalesce(p_data ->> 'part', '')), 40), ''), m.instrument), coalesce(nullif(p_data ->> 'state', ''), 'ready'))
    on conflict (session_id, member_id) do update set seen_at = now(),
      part = case when p_data ? 'part' then nullif(left(btrim(coalesce(p_data ->> 'part', '')), 40), '') else public.bandroom_session_members.part end,
      state = coalesce(nullif(p_data ->> 'state', ''), public.bandroom_session_members.state);
  end if;

  if p_action = 'start' and s.status = 'lobby' then
    -- a few seconds' notice, so every phone is recording before the band comes in
    update public.bandroom_sessions set status = 'recording', started_at = now() + interval '5 seconds' where id = s.id and status = 'lobby';
  elsif p_action = 'stop' and s.status = 'recording' then
    update public.bandroom_sessions set status = 'done', stopped_at = now() where id = s.id and status = 'recording';
  elsif p_action = 'song' then
    select id into v_song from public.bandroom_songs where id = nullif(p_data ->> 'song_id', '')::uuid and band_id = b.id;
    update public.bandroom_sessions set song_id = v_song, title = coalesce((select title from public.bandroom_songs where id = v_song), 'Band session') where id = s.id;
  end if;

  select * into s from public.bandroom_sessions where id = s.id;
  return (to_jsonb(s) - 'band_id') || jsonb_build_object('server_now', clock_timestamp(), 'members', (
    select coalesce(jsonb_agg(jsonb_build_object('member_id', x.member_id, 'name', mm.name, 'part', x.part, 'state', x.state,
      'here', x.seen_at > now() - interval '20 seconds') order by mm.created_at), '[]'::jsonb)
    from public.bandroom_session_members x join public.bandroom_members mm on mm.id = x.member_id where x.session_id = s.id));
end $$;

-- Is a session open right now? (for the "join" banner)
create function public.bandroom_live(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  b := public.bandroom__band(p_token);
  return (select jsonb_build_object('id', s.id, 'title', s.title, 'status', s.status, 'people', (
      select coalesce(jsonb_agg(mm.name order by mm.created_at), '[]'::jsonb) from public.bandroom_session_members x join public.bandroom_members mm on mm.id = x.member_id
      where x.session_id = s.id and x.seen_at > now() - interval '40 seconds'))
    from public.bandroom_sessions s where s.band_id = b.id and s.status in ('lobby', 'recording') and s.created_at > now() - interval '6 hours'
      and exists (select 1 from public.bandroom_session_members x where x.session_id = s.id and x.seen_at > now() - interval '40 seconds')
    order by s.created_at desc limit 1);
end $$;

-- After a stem's file is saved as a take, tie it to its session. The first one in becomes the
-- session's main take (what shows in the list); the rest are stems under it.
create function public.bandroom_attach_stem(p_token text, p_member uuid, p_session uuid, p_take uuid, p_part text, p_offset numeric)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands; v_main uuid;
begin
  b := public.bandroom__band(p_token);
  if not exists (select 1 from public.bandroom_sessions where id = p_session and band_id = b.id) then raise exception 'not_found'; end if;
  perform pg_advisory_xact_lock(hashtext(p_session::text));
  select id into v_main from public.bandroom_takes where session_id = p_session and kind = 'take' and id <> p_take limit 1;
  update public.bandroom_takes t set session_id = p_session, part = nullif(left(btrim(coalesce(p_part, '')), 40), ''),
    start_offset = p_offset, kind = case when v_main is null then 'take' else 'stem' end,
    song_id = (select song_id from public.bandroom_sessions where id = p_session)
    where t.id = p_take and t.band_id = b.id and t.member_id = p_member;
  if not found then raise exception 'not_found'; end if;
  update public.bandroom_session_members set state = 'saved', seen_at = now() where session_id = p_session and member_id = p_member;
  return jsonb_build_object('main_take', coalesce(v_main, p_take));
end $$;

create function public.bandroom_stems(p_token text, p_session uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  b := public.bandroom__band(p_token);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'path', t.path, 'author', t.author, 'member_id', t.member_id, 'part', t.part, 'kind', t.kind,
      'start_offset', t.start_offset, 'duration', t.duration, 'bytes', t.bytes, 'peaks', t.peaks) order by (t.kind = 'take') desc, t.created_at), '[]'::jsonb)
    from public.bandroom_takes t where t.band_id = b.id and t.session_id = p_session and t.kind in ('take', 'stem'));
end $$;

revoke execute on function public.bandroom_session(text, uuid, text, uuid, jsonb) from public;
revoke execute on function public.bandroom_live(text) from public;
revoke execute on function public.bandroom_attach_stem(text, uuid, uuid, uuid, text, numeric) from public;
revoke execute on function public.bandroom_stems(text, uuid) from public;
grant execute on function public.bandroom_session(text, uuid, text, uuid, jsonb), public.bandroom_live(text),
  public.bandroom_attach_stem(text, uuid, uuid, uuid, text, numeric), public.bandroom_stems(text, uuid) to anon, authenticated;
