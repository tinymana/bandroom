// Bandroom recordings: hands out one-time upload links and expiring listening links, and deletes files.
// The caller proves band membership with the band's invite token.
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const EXT = new Set(["webm", "weba", "m4a", "mp4", "mp3", "wav", "ogg", "oga", "opus", "aac", "flac", "aif", "aiff", "caf", "mov", "3gp"]);
const MAX_BYTES = 200 * 1024 * 1024;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: band } = await sb.from("bandroom_bands").select("id, storage_key, quota_bytes").eq("token", String(body.token ?? "")).maybeSingle();
  if (!band) return json({ error: "band_not_found" }, 404);

  if (body.action === "sign") {
    const ext = String(body.ext ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!EXT.has(ext)) return json({ error: "bad_type" }, 400);
    const size = Number(body.size) || 0;
    if (size <= 0 || size > MAX_BYTES) return json({ error: "too_big", max_bytes: MAX_BYTES }, 413);
    const { data: rows } = await sb.from("bandroom_takes").select("bytes").eq("band_id", band.id);
    const used = (rows ?? []).reduce((a: number, r: { bytes: number }) => a + Number(r.bytes || 0), 0);
    if (used + size > Number(band.quota_bytes)) return json({ error: "band_storage_full" }, 413);
    const path = `${band.storage_key}/${crypto.randomUUID()}.${ext}`;
    const { data, error } = await sb.storage.from("bandroom").createSignedUploadUrl(path);
    if (error || !data) return json({ error: "sign_failed", detail: error?.message }, 500);
    return json({ path, url: data.signedUrl, upload_token: data.token });
  }

  if (body.action === "urls") { // listening links, good for 12 hours
    const mine = (Array.isArray(body.paths) ? body.paths : []).map(String).filter((p) => p.startsWith(band.storage_key + "/") && !p.includes("..")).slice(0, 300);
    if (!mine.length) return json({ urls: {} });
    const { data, error } = await sb.storage.from("bandroom").createSignedUrls(mine, 12 * 3600);
    if (error) return json({ error: "sign_failed" }, 500);
    const urls: Record<string, string> = {};
    for (const d of data ?? []) if (d.path && d.signedUrl) urls[d.path] = d.signedUrl.slice(d.signedUrl.indexOf("/object/sign/"));
    return json({ urls });
  }

  if (body.action === "delete_band") {
    const { data: owner } = await sb.rpc("bandroom__owner", { p_band: band.id });
    if (!owner || owner !== body.member_id) return json({ error: "owner_only" }, 403);
    for (let i = 0; i < 100; i++) {
      const { data: files } = await sb.storage.from("bandroom").list(band.storage_key, { limit: 200 });
      if (!files?.length) break;
      const { error } = await sb.storage.from("bandroom").remove(files.map((f) => `${band.storage_key}/${f.name}`));
      if (error) return json({ error: "delete_failed" }, 500);
    }
    const { error } = await sb.from("bandroom_bands").delete().eq("id", band.id);
    return error ? json({ error: "delete_failed" }, 500) : json({ ok: true });
  }

  if (body.action === "delete") {
    const { data: take } = await sb.from("bandroom_takes").select("id, path, kind, session_id, member_id").eq("id", String(body.take_id ?? "")).eq("band_id", band.id).maybeSingle();
    if (!take) return json({ error: "not_found" }, 404);
    if (take.member_id && take.member_id !== body.member_id) return json({ error: "not_yours" }, 403);
    // A session's main take goes together with the stems under it.
    let gone = [{ id: take.id, path: take.path }];
    if (take.kind === "take" && take.session_id) {
      const { data: stems } = await sb.from("bandroom_takes").select("id, path").eq("band_id", band.id).eq("session_id", take.session_id).eq("kind", "stem");
      gone = gone.concat(stems ?? []);
    }
    await sb.storage.from("bandroom").remove(gone.map((g) => g.path));
    const { error } = await sb.from("bandroom_takes").delete().in("id", gone.map((g) => g.id));
    if (error) return json({ error: "delete_failed" }, 500);
    return json({ ok: true });
  }

  return json({ error: "unknown_action" }, 400);
});
