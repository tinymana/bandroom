-- Bandroom scheduler: practices, gigs, and "which night works?" polls.

create table public.bandroom_events (
  id uuid primary key default gen_random_uuid(),
  band_id uuid not null references public.bandroom_bands on delete cascade,
  kind text not null default 'practice' check (kind in ('practice', 'gig', 'other')),
  title text not null check (char_length(title) between 1 and 120),
  place text check (char_length(place) <= 200),
  notes text check (char_length(notes) <= 2000),
  duration_min int not null default 120 check (duration_min between 15 and 1440),
  slots jsonb not null, -- [{id, at}] proposed start times; one slot = a set date
  confirmed_slot text,  -- id of the slot the band locked in
  member_id uuid references public.bandroom_members on delete set null,
  author text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index on public.bandroom_events (band_id, created_at desc);
create index on public.bandroom_events (member_id);
comment on table public.bandroom_events is 'Bandroom schedule: practices and gigs with one or more proposed times (slots). Access only via bandroom_* functions.';

create table public.bandroom_rsvps (
  event_id uuid not null references public.bandroom_events on delete cascade,
  member_id uuid not null references public.bandroom_members on delete cascade,
  slot_id text not null,
  answer text not null check (answer in ('yes', 'maybe', 'no')),
  updated_at timestamptz not null default now(),
  primary key (event_id, member_id, slot_id)
);
create index on public.bandroom_rsvps (member_id);
comment on table public.bandroom_rsvps is 'Bandroom schedule answers: who is in, maybe or out for each proposed time. Access only via bandroom_* functions.';

alter table public.bandroom_events enable row level security;
alter table public.bandroom_rsvps enable row level security;
revoke all on public.bandroom_events, public.bandroom_rsvps from anon, authenticated;

create function public.bandroom_events(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  b := public.bandroom__band(p_token);
  return (select coalesce(jsonb_agg((to_jsonb(e) - 'band_id') || jsonb_build_object('rsvps', (
      select coalesce(jsonb_agg(jsonb_build_object('member_id', r.member_id, 'slot_id', r.slot_id, 'answer', r.answer)), '[]'::jsonb)
      from public.bandroom_rsvps r where r.event_id = e.id)) order by e.created_at desc), '[]'::jsonb)
    from (select * from public.bandroom_events where band_id = b.id order by created_at desc limit 200) e);
end $$;

create function public.bandroom_save_event(p_token text, p_member uuid, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bandroom_bands; m public.bandroom_members; r jsonb; v_slots jsonb; v_confirm text;
  v_id uuid := nullif(p_data ->> 'id', '')::uuid;
  v_title text := nullif(left(btrim(coalesce(p_data ->> 'title', '')), 120), '');
begin
  b := public.bandroom__band(p_token);
  select * into m from public.bandroom_members where id = p_member and band_id = b.id;
  if not found then raise exception 'member_not_found'; end if;

  if p_data ? 'slots' then
    select jsonb_agg(jsonb_build_object('id', x.id, 'at', x.at) order by x.at) into v_slots
    from (select coalesce(nullif(left(e.value ->> 'id', 12), ''), substr(md5(random()::text), 1, 8)) as id, (e.value ->> 'at')::timestamptz as at
          from jsonb_array_elements(p_data -> 'slots') as e(value)) x;
    if v_slots is null or jsonb_array_length(v_slots) > 8 then raise exception 'bad_slots'; end if;
  end if;

  if v_id is null then
    if v_slots is null then raise exception 'bad_slots'; end if;
    if (select count(*) from public.bandroom_events where band_id = b.id) >= 1000 then raise exception 'too_many'; end if;
    insert into public.bandroom_events as e (band_id, kind, title, place, notes, duration_min, slots, confirmed_slot, member_id, author)
    values (b.id, coalesce(nullif(p_data ->> 'kind', ''), 'practice'), coalesce(v_title, 'Practice'), nullif(left(btrim(coalesce(p_data ->> 'place', '')), 200), ''),
            nullif(left(p_data ->> 'notes', 2000), ''), coalesce(public.bandroom__num(p_data ->> 'duration_min', 15, 1440)::int, 120), v_slots,
            case when jsonb_array_length(v_slots) = 1 then v_slots -> 0 ->> 'id' end, m.id, m.name)
    returning to_jsonb(e) - 'band_id' into r;
    -- whoever proposes a time is in for it
    insert into public.bandroom_rsvps (event_id, member_id, slot_id, answer)
    select (r ->> 'id')::uuid, m.id, s.value ->> 'id', 'yes' from jsonb_array_elements(v_slots) as s(value);
  else
    v_confirm := case when p_data ? 'confirmed_slot' then nullif(p_data ->> 'confirmed_slot', '') end;
    update public.bandroom_events as e set
      title = coalesce(v_title, e.title),
      kind = coalesce(nullif(p_data ->> 'kind', ''), e.kind),
      place = case when p_data ? 'place' then nullif(left(btrim(coalesce(p_data ->> 'place', '')), 200), '') else e.place end,
      notes = case when p_data ? 'notes' then nullif(left(p_data ->> 'notes', 2000), '') else e.notes end,
      duration_min = coalesce(public.bandroom__num(p_data ->> 'duration_min', 15, 1440)::int, e.duration_min),
      slots = coalesce(v_slots, e.slots),
      confirmed_slot = case
        when p_data ? 'confirmed_slot' then (select s.value ->> 'id' from jsonb_array_elements(coalesce(v_slots, e.slots)) as s(value) where s.value ->> 'id' = v_confirm limit 1)
        when v_slots is not null and jsonb_array_length(v_slots) = 1 then v_slots -> 0 ->> 'id'
        when v_slots is not null and not exists (select 1 from jsonb_array_elements(v_slots) as s(value) where s.value ->> 'id' = e.confirmed_slot) then null
        else e.confirmed_slot end,
      updated_at = now()
    where e.id = v_id and e.band_id = b.id returning to_jsonb(e) - 'band_id' into r;
    if r is null then raise exception 'not_found'; end if;
    delete from public.bandroom_rsvps x where x.event_id = v_id
      and not exists (select 1 from jsonb_array_elements(r -> 'slots') as s(value) where s.value ->> 'id' = x.slot_id);
  end if;
  return r;
end $$;

create function public.bandroom_rsvp(p_token text, p_member uuid, p_event uuid, p_slot text, p_answer text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands;
begin
  b := public.bandroom__band(p_token);
  if not exists (select 1 from public.bandroom_members where id = p_member and band_id = b.id) then raise exception 'member_not_found'; end if;
  if not exists (select 1 from public.bandroom_events e, jsonb_array_elements(e.slots) as s(value)
                 where e.id = p_event and e.band_id = b.id and s.value ->> 'id' = p_slot) then raise exception 'not_found'; end if;
  if p_answer is null or p_answer = '' then
    delete from public.bandroom_rsvps where event_id = p_event and member_id = p_member and slot_id = p_slot;
  else
    insert into public.bandroom_rsvps (event_id, member_id, slot_id, answer) values (p_event, p_member, p_slot, p_answer)
    on conflict (event_id, member_id, slot_id) do update set answer = excluded.answer, updated_at = now();
  end if;
  return true;
end $$;

create function public.bandroom_delete_event(p_token text, p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare b public.bandroom_bands; n int;
begin
  b := public.bandroom__band(p_token);
  delete from public.bandroom_events where id = p_id and band_id = b.id;
  get diagnostics n = row_count;
  return n > 0;
end $$;

revoke execute on function public.bandroom_events(text) from public;
revoke execute on function public.bandroom_save_event(text, uuid, jsonb) from public;
revoke execute on function public.bandroom_rsvp(text, uuid, uuid, text, text) from public;
revoke execute on function public.bandroom_delete_event(text, uuid) from public;
grant execute on function public.bandroom_events(text), public.bandroom_save_event(text, uuid, jsonb),
  public.bandroom_rsvp(text, uuid, uuid, text, text), public.bandroom_delete_event(text, uuid) to anon, authenticated;
