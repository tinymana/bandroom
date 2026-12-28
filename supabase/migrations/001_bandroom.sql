-- Bandroom: band practice app (recordings, feedback, songs, setlists, ideas).
-- Nobody signs in. A band is reached with the secret token in its invite link, and every
-- table is reachable only through the bandroom_* functions below (RLS on, no policies).

create table public.bandroom_bands (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,
  storage_key text not null unique,
  name text not null check (char_length(name) between 1 and 60),
  quota_bytes bigint not null default 5368709120, -- 5 GB of recordings per band
  ai_day date,
  ai_count int not null default 0,
  created_from text,
  created_at timestamptz not null default now()
);
comment on table public.bandroom_bands is 'Bandroom bands. token = the secret in the invite link. Access only via bandroom_* functions.';

create table public.bandroom_members (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  instrument text check (char_length(instrument) <= 40),
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index on public.bandroom_members (band_id);
comment on table public.bandroom_members is 'Bandroom band members (a name and what they play; no accounts). Access only via bandroom_* functions.';

create table public.bandroom_songs (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  status text not null default 'idea' check (status in ('idea', 'learning', 'tight', 'gig')),
  key text check (char_length(key) <= 20),
  bpm numeric check (bpm between 20 and 400),
  chart text check (char_length(chart) <= 20000),
  notes text check (char_length(notes) <= 5000),
  updated_by text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index on public.bandroom_songs (band_id);
comment on table public.bandroom_songs is 'Bandroom songs: status, key, tempo, chord chart and notes. Access only via bandroom_* functions.';

create table public.bandroom_takes (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  song_id uuid references public.bandroom_songs on delete set null,
  kind text not null default 'take' check (kind in ('take', 'memo')),
  title text not null check (char_length(title) between 1 and 120),
  path text not null unique,
  mime text,
  bytes bigint not null default 0,
  duration numeric,
  bpm numeric check (bpm between 20 and 400),
  key text check (char_length(key) <= 20),
  peaks jsonb,
  member_id uuid references public.bandroom_members on delete set null,
  author text,
  recorded_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index on public.bandroom_takes (band_id, recorded_at desc);
create index on public.bandroom_takes (song_id);
create index on public.bandroom_takes (member_id);
comment on table public.bandroom_takes is 'Bandroom recordings (practice takes and riff memos). path = file in the bandroom storage bucket. Access only via bandroom_* functions and the bandroom-files edge function.';

create table public.bandroom_comments (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  take_id uuid not null references public.bandroom_takes on delete cascade,
  member_id uuid references public.bandroom_members on delete set null,
  author text,
  t numeric check (t >= 0), -- seconds into the take; null = about the whole take
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index on public.bandroom_comments (take_id);
create index on public.bandroom_comments (band_id);
create index on public.bandroom_comments (member_id);
comment on table public.bandroom_comments is 'Bandroom feedback on a take, optionally pinned to a moment (t seconds). Access only via bandroom_* functions.';

create table public.bandroom_ideas (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  member_id uuid references public.bandroom_members on delete set null,
  author text,
  kind text not null default 'note' check (kind in ('note', 'lyric', 'riff', 'ai')),
  title text check (char_length(title) <= 120),
  body text check (char_length(body) <= 8000),
  take_id uuid references public.bandroom_takes on delete set null,
  song_id uuid references public.bandroom_songs on delete set null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index on public.bandroom_ideas (band_id, created_at desc);
create index on public.bandroom_ideas (take_id);
create index on public.bandroom_ideas (song_id);
create index on public.bandroom_ideas (member_id);
comment on table public.bandroom_ideas is 'Bandroom ideas: notes, lyrics, riff memos and kept AI suggestions. Access only via bandroom_* functions.';

create table public.bandroom_setlists (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  song_ids uuid[] not null default '{}',
  notes text check (char_length(notes) <= 5000),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index on public.bandroom_setlists (band_id);
comment on table public.bandroom_setlists is 'Bandroom setlists: an ordered list of song ids. Access only via bandroom_* functions.';

alter table public.bandroom_bands enable row level security;
alter table public.bandroom_members enable row level security;
alter table public.bandroom_songs enable row level security;
alter table public.bandroom_takes enable row level security;
alter table public.bandroom_comments enable row level security;
alter table public.bandroom_ideas enable row level security;
alter table public.bandroom_setlists enable row level security;
revoke all on public.bandroom_bands, public.bandroom_members, public.bandroom_songs, public.bandroom_takes,
  public.bandroom_comments, public.bandroom_ideas, public.bandroom_setlists from anon, authenticated;

-- Recordings live in a public bucket under an unguessable per-band folder. Nothing can be
-- listed, and uploads only happen through one-time links from the bandroom-files function.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bandroom', 'bandroom', true, 209715200, array['audio/*', 'video/mp4', 'video/webm', 'video/quicktime'])
on conflict (id) do nothing;

-- ---------- helpers (not callable from outside) ----------

create function public.bandroom__band(p_token text) returns public.bandroom_bands
language plpgsql stable security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  select * into b from public.bandroom_bands where token = p_token;
  if not found then raise exception 'band_not_found'; end if;
  return b;
end $$;

create function public.bandroom__num(p text, lo numeric, hi numeric) returns numeric
language plpgsql immutable set search_path = '' as $$
declare v numeric;
begin
  if p is null or p = '' then return null; end if;
  begin v := p::numeric; exception when others then return null; end;
  if v < lo or v > hi then return null; end if;
  return v;
end $$;

-- Daily cap on AI suggestions per band; used by the bandroom-spark edge function.
create function public.bandroom_ai_tick(p_token text, p_limit int default 40) returns boolean
language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  b := public.bandroom__band(p_token);
  if b.ai_day is distinct from current_date then
    update public.bandroom_bands set ai_day = current_date, ai_count = 1 where id = b.id;
    return true;
  end if;
  if b.ai_count >= p_limit then return false; end if;
  update public.bandroom_bands set ai_count = ai_count + 1 where id = b.id;
  return true;
end $$;

revoke execute on function public.bandroom__band(text) from public, anon, authenticated;
revoke execute on function public.bandroom__num(text, numeric, numeric) from public, anon, authenticated;
revoke execute on function public.bandroom_ai_tick(text, int) from public, anon, authenticated;

-- ---------- the app's API ----------

create function public.bandroom_create_band(p_name text, p_member text, p_instrument text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_ip text; v_from text; b public.bandroom_bands; m public.bandroom_members;
begin
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 then raise exception 'bad_band_name'; end if;
  if p_member is null or char_length(btrim(p_member)) not between 1 and 40 then raise exception 'bad_member_name'; end if;
  begin
    v_ip := btrim(split_part(coalesce(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ''), ',', 1));
  exception when others then v_ip := '';
  end;
  if v_ip <> '' then
    v_from := encode(extensions.digest(v_ip || '|bandroom|' || current_date, 'sha256'), 'hex');
    if (select count(*) from public.bandroom_bands where created_from = v_from and created_at > now() - interval '1 day') >= 8 then
      raise exception 'too_many_bands';
    end if;
  end if;
  insert into public.bandroom_bands (token, storage_key, name, created_from)
  values (translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_'),
          encode(extensions.gen_random_bytes(12), 'hex'), btrim(p_name), v_from)
  returning * into b;
  insert into public.bandroom_members (band_id, name, instrument)
  values (b.id, btrim(p_member), nullif(left(btrim(coalesce(p_instrument, '')), 40), ''))
  returning * into m;
  return jsonb_build_object('token', b.token, 'member', jsonb_build_object('id', m.id, 'name', m.name, 'instrument', m.instrument));
end $$;

create function public.bandroom_peek(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  b := public.bandroom__band(p_token);
  return jsonb_build_object('name', b.name, 'members', (
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'instrument', instrument) order by created_at), '[]'::jsonb)
    from public.bandroom_members where band_id = b.id));
end $$;

create function public.bandroom_join(p_token text, p_name text, p_instrument text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands; m public.bandroom_members;
begin
  b := public.bandroom__band(p_token);
  if p_name is null or char_length(btrim(p_name)) not between 1 and 40 then raise exception 'bad_member_name'; end if;
  select * into m from public.bandroom_members where band_id = b.id and lower(name) = lower(btrim(p_name)) limit 1;
  if not found then
    if (select count(*) from public.bandroom_members where band_id = b.id) >= 40 then raise exception 'band_full'; end if;
    insert into public.bandroom_members (band_id, name, instrument)
    values (b.id, btrim(p_name), nullif(left(btrim(coalesce(p_instrument, '')), 40), '')) returning * into m;
  end if;
  return jsonb_build_object('id', m.id, 'name', m.name, 'instrument', m.instrument);
end $$;

create function public.bandroom_state(p_token text, p_member uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  b := public.bandroom__band(p_token);
  if p_member is not null then
    update public.bandroom_members set last_seen = now() where id = p_member and band_id = b.id and last_seen < now() - interval '1 minute';
  end if;
  return jsonb_build_object(
    'band', jsonb_build_object('name', b.name, 'storage_key', b.storage_key, 'quota_bytes', b.quota_bytes, 'created_at', b.created_at,
      'used_bytes', (select coalesce(sum(bytes), 0) from public.bandroom_takes where band_id = b.id)),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'instrument', instrument, 'last_seen', last_seen) order by created_at), '[]'::jsonb)
      from public.bandroom_members where band_id = b.id),
    'songs', (select coalesce(jsonb_agg(to_jsonb(s) - 'band_id' order by lower(s.title)), '[]'::jsonb) from public.bandroom_songs s where s.band_id = b.id),
    'takes', (select coalesce(jsonb_agg((to_jsonb(t) - 'band_id' - 'peaks') || jsonb_build_object(
        'comments', (select count(*) from public.bandroom_comments c where c.take_id = t.id),
        'last_comment_at', (select max(c.created_at) from public.bandroom_comments c where c.take_id = t.id))
        order by t.recorded_at desc), '[]'::jsonb)
      from public.bandroom_takes t where t.band_id = b.id),
    'ideas', (select coalesce(jsonb_agg(to_jsonb(i) - 'band_id' order by i.created_at desc), '[]'::jsonb) from public.bandroom_ideas i where i.band_id = b.id),
    'setlists', (select coalesce(jsonb_agg(to_jsonb(l) - 'band_id' order by l.created_at desc), '[]'::jsonb) from public.bandroom_setlists l where l.band_id = b.id),
    'server_time', now());
end $$;

create function public.bandroom_take(p_token text, p_take uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bandroom_bands; r jsonb;
begin
  b := public.bandroom__band(p_token);
  select (to_jsonb(t) - 'band_id') || jsonb_build_object('comment_list', (
      select coalesce(jsonb_agg(to_jsonb(c) - 'band_id' order by c.t nulls first, c.created_at), '[]'::jsonb)
      from public.bandroom_comments c where c.take_id = t.id))
    into r from public.bandroom_takes t where t.id = p_take and t.band_id = b.id;
  if r is null then raise exception 'not_found'; end if;
  return r;
end $$;

create function public.bandroom_save(p_token text, p_member uuid, p_kind text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bandroom_bands; m public.bandroom_members; r jsonb;
  v_id uuid := nullif(p_data ->> 'id', '')::uuid;
  v_song uuid := nullif(p_data ->> 'song_id', '')::uuid;
  v_take uuid := nullif(p_data ->> 'take_id', '')::uuid;
  v_title text := nullif(left(btrim(coalesce(p_data ->> 'title', '')), 120), '');
  v_bytes bigint; v_ids uuid[];
begin
  b := public.bandroom__band(p_token);
  select * into m from public.bandroom_members where id = p_member and band_id = b.id;
  if not found then raise exception 'member_not_found'; end if;
  if v_song is not null and not exists (select 1 from public.bandroom_songs where id = v_song and band_id = b.id) then v_song := null; end if;
  if v_take is not null and not exists (select 1 from public.bandroom_takes where id = v_take and band_id = b.id) then
    if p_kind = 'comment' then raise exception 'not_found'; end if;
    v_take := null;
  end if;

  if p_kind = 'song' then
    if v_id is null then
      if v_title is null then raise exception 'title_required'; end if;
      if (select count(*) from public.bandroom_songs where band_id = b.id) >= 500 then raise exception 'too_many'; end if;
      insert into public.bandroom_songs as s (band_id, title, status, key, bpm, chart, notes, updated_by)
      values (b.id, v_title, coalesce(nullif(p_data ->> 'status', ''), 'idea'), nullif(left(p_data ->> 'key', 20), ''),
              public.bandroom__num(p_data ->> 'bpm', 20, 400), left(p_data ->> 'chart', 20000), left(p_data ->> 'notes', 5000), m.name)
      returning to_jsonb(s) - 'band_id' into r;
    else
      update public.bandroom_songs as s set
        title = coalesce(v_title, s.title),
        status = coalesce(nullif(p_data ->> 'status', ''), s.status),
        key = case when p_data ? 'key' then nullif(left(p_data ->> 'key', 20), '') else s.key end,
        bpm = case when p_data ? 'bpm' then public.bandroom__num(p_data ->> 'bpm', 20, 400) else s.bpm end,
        chart = case when p_data ? 'chart' then left(p_data ->> 'chart', 20000) else s.chart end,
        notes = case when p_data ? 'notes' then left(p_data ->> 'notes', 5000) else s.notes end,
        updated_by = m.name, updated_at = now()
      where s.id = v_id and s.band_id = b.id returning to_jsonb(s) - 'band_id' into r;
    end if;

  elsif p_kind = 'take_new' then -- called right after the file has been uploaded
    if p_data ->> 'path' is null or left(p_data ->> 'path', char_length(b.storage_key) + 1) <> b.storage_key || '/' then raise exception 'bad_path'; end if;
    select coalesce((o.metadata ->> 'size')::bigint, 0) into v_bytes from storage.objects o where o.bucket_id = 'bandroom' and o.name = p_data ->> 'path';
    if not found then raise exception 'upload_missing'; end if;
    if jsonb_typeof(p_data -> 'peaks') = 'array' and jsonb_array_length(p_data -> 'peaks') > 800 then raise exception 'bad_peaks'; end if;
    insert into public.bandroom_takes as t (band_id, song_id, kind, title, path, mime, bytes, duration, bpm, key, peaks, member_id, author, recorded_at)
    values (b.id, v_song, case when p_data ->> 'kind' = 'memo' then 'memo' else 'take' end, coalesce(v_title, 'Untitled take'), p_data ->> 'path',
            left(p_data ->> 'mime', 60), v_bytes, public.bandroom__num(p_data ->> 'duration', 0, 86400), public.bandroom__num(p_data ->> 'bpm', 20, 400),
            nullif(left(p_data ->> 'key', 20), ''), case when jsonb_typeof(p_data -> 'peaks') = 'array' then p_data -> 'peaks' end, m.id, m.name,
            coalesce(nullif(p_data ->> 'recorded_at', '')::timestamptz, now()))
    returning to_jsonb(t) - 'band_id' - 'peaks' into r;

  elsif p_kind = 'take' then
    update public.bandroom_takes as t set
      title = coalesce(v_title, t.title),
      song_id = case when p_data ? 'song_id' then v_song else t.song_id end,
      bpm = case when p_data ? 'bpm' then public.bandroom__num(p_data ->> 'bpm', 20, 400) else t.bpm end,
      key = case when p_data ? 'key' then nullif(left(p_data ->> 'key', 20), '') else t.key end
    where t.id = v_id and t.band_id = b.id returning to_jsonb(t) - 'band_id' - 'peaks' into r;

  elsif p_kind = 'comment' then
    if v_take is null then raise exception 'not_found'; end if;
    if nullif(btrim(coalesce(p_data ->> 'body', '')), '') is null then raise exception 'body_required'; end if;
    if (select count(*) from public.bandroom_comments where take_id = v_take) >= 1000 then raise exception 'too_many'; end if;
    insert into public.bandroom_comments as c (band_id, take_id, member_id, author, t, body)
    values (b.id, v_take, m.id, m.name, public.bandroom__num(p_data ->> 't', 0, 86400), left(btrim(p_data ->> 'body'), 2000))
    returning to_jsonb(c) - 'band_id' into r;

  elsif p_kind = 'idea' then
    if v_id is null then
      if (select count(*) from public.bandroom_ideas where band_id = b.id) >= 2000 then raise exception 'too_many'; end if;
      insert into public.bandroom_ideas as i (band_id, member_id, author, kind, title, body, take_id, song_id)
      values (b.id, m.id, m.name, coalesce(nullif(p_data ->> 'kind', ''), 'note'), v_title, left(p_data ->> 'body', 8000), v_take, v_song)
      returning to_jsonb(i) - 'band_id' into r;
    else
      update public.bandroom_ideas as i set
        title = case when p_data ? 'title' then v_title else i.title end,
        body = case when p_data ? 'body' then left(p_data ->> 'body', 8000) else i.body end,
        song_id = case when p_data ? 'song_id' then v_song else i.song_id end,
        updated_at = now()
      where i.id = v_id and i.band_id = b.id returning to_jsonb(i) - 'band_id' into r;
    end if;

  elsif p_kind = 'setlist' then
    if p_data ? 'song_ids' then
      select coalesce(array_agg(x.id order by x.ord), '{}') into v_ids
      from (select e.value::uuid as id, e.ord from jsonb_array_elements_text(p_data -> 'song_ids') with ordinality as e(value, ord)) x
      where exists (select 1 from public.bandroom_songs s where s.id = x.id and s.band_id = b.id);
    end if;
    if v_id is null then
      if v_title is null then v_title := nullif(left(btrim(coalesce(p_data ->> 'name', '')), 120), ''); end if;
      if v_title is null then raise exception 'title_required'; end if;
      if (select count(*) from public.bandroom_setlists where band_id = b.id) >= 200 then raise exception 'too_many'; end if;
      insert into public.bandroom_setlists as l (band_id, name, song_ids, notes)
      values (b.id, v_title, coalesce(v_ids, '{}'), left(p_data ->> 'notes', 5000)) returning to_jsonb(l) - 'band_id' into r;
    else
      update public.bandroom_setlists as l set
        name = coalesce(nullif(left(btrim(coalesce(p_data ->> 'name', '')), 120), ''), l.name),
        song_ids = case when p_data ? 'song_ids' then v_ids else l.song_ids end,
        notes = case when p_data ? 'notes' then left(p_data ->> 'notes', 5000) else l.notes end,
        updated_at = now()
      where l.id = v_id and l.band_id = b.id returning to_jsonb(l) - 'band_id' into r;
    end if;

  elsif p_kind = 'band' then
    update public.bandroom_bands set name = coalesce(nullif(left(btrim(coalesce(p_data ->> 'name', '')), 60), ''), name) where id = b.id
    returning jsonb_build_object('name', name) into r;

  elsif p_kind = 'member' then
    update public.bandroom_members as mm set
      name = coalesce(nullif(left(btrim(coalesce(p_data ->> 'name', '')), 40), ''), mm.name),
      instrument = case when p_data ? 'instrument' then nullif(left(btrim(coalesce(p_data ->> 'instrument', '')), 40), '') else mm.instrument end
    where mm.id = m.id returning jsonb_build_object('id', mm.id, 'name', mm.name, 'instrument', mm.instrument) into r;

  else
    raise exception 'unknown_kind';
  end if;

  if r is null then raise exception 'not_found'; end if;
  return r;
end $$;

create function public.bandroom_delete(p_token text, p_kind text, p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands; n int;
begin
  b := public.bandroom__band(p_token);
  if p_kind = 'song' then
    delete from public.bandroom_songs where id = p_id and band_id = b.id;
    get diagnostics n = row_count;
    update public.bandroom_setlists set song_ids = array_remove(song_ids, p_id) where band_id = b.id and p_id = any (song_ids);
  elsif p_kind = 'comment' then
    delete from public.bandroom_comments where id = p_id and band_id = b.id; get diagnostics n = row_count;
  elsif p_kind = 'idea' then
    delete from public.bandroom_ideas where id = p_id and band_id = b.id; get diagnostics n = row_count;
  elsif p_kind = 'setlist' then
    delete from public.bandroom_setlists where id = p_id and band_id = b.id; get diagnostics n = row_count;
  else
    raise exception 'unknown_kind'; -- recordings are deleted by the bandroom-files function, which also removes the file
  end if;
  return n > 0;
end $$;

revoke execute on function public.bandroom_create_band(text, text, text) from public;
revoke execute on function public.bandroom_peek(text) from public;
revoke execute on function public.bandroom_join(text, text, text) from public;
revoke execute on function public.bandroom_state(text, uuid) from public;
revoke execute on function public.bandroom_take(text, uuid) from public;
revoke execute on function public.bandroom_save(text, uuid, text, jsonb) from public;
revoke execute on function public.bandroom_delete(text, text, uuid) from public;
grant execute on function public.bandroom_create_band(text, text, text), public.bandroom_peek(text), public.bandroom_join(text, text, text),
  public.bandroom_state(text, uuid), public.bandroom_take(text, uuid), public.bandroom_save(text, uuid, text, jsonb),
  public.bandroom_delete(text, text, uuid) to anon, authenticated;
grant execute on function public.bandroom_ai_tick(text, int) to service_role;
