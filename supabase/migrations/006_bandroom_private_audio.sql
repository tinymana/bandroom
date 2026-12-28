-- Recordings are only reachable through expiring links that bandroom-files hands to band members.
update storage.buckets set public = false where id = 'bandroom';
