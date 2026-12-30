-- Bandroom runs in its own Supabase project. Newer projects don't hand out table access by default,
-- and the edge functions work through service_role, so say it out loud. Browsers still get nothing directly.
grant usage on schema public to anon, authenticated, service_role;
grant all on public.bandroom_bands, public.bandroom_members, public.bandroom_songs, public.bandroom_takes, public.bandroom_comments,
  public.bandroom_ideas, public.bandroom_setlists, public.bandroom_events, public.bandroom_rsvps, public.bandroom_sessions,
  public.bandroom_session_members, public.bandroom_splits to service_role;
revoke all on public.bandroom_bands, public.bandroom_members, public.bandroom_songs, public.bandroom_takes, public.bandroom_comments,
  public.bandroom_ideas, public.bandroom_setlists, public.bandroom_events, public.bandroom_rsvps, public.bandroom_sessions,
  public.bandroom_session_members, public.bandroom_splits from anon, authenticated;
