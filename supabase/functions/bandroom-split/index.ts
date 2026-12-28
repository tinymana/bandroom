// Bandroom backing tracks: splits a recording into stems with ElevenLabs and files them under the take.
// Needs the ELEVENLABS_API_KEY secret. Each split spends that account's credits; the caps live in bandroom_split_claim.
import { createClient } from "jsr:@supabase/supabase-js@2";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function partName(file: string): string {
  const f = file.toLowerCase();
  if (/vocal|voice/.test(f)) return "Vocals";
  if (/drum|percussion/.test(f)) return "Drums";
  if (/bass/.test(f)) return "Bass";
  if (/guitar/.test(f)) return "Guitar";
  if (/piano|key/.test(f)) return "Keys";
  return "Everything else";
}

/** Reads the files out of a zip using its central directory. */
async function unzip(buf: Uint8Array): Promise<{ name: string; data: Uint8Array }[]> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let e = buf.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("not a zip");
  const count = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  const out: { name: string; data: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true), at = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    const start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
    const raw = buf.subarray(start, start + size);
    if (size && !name.endsWith("/")) {
      const data = method === 0 ? raw : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
      out.push({ name, data });
    }
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const token = String(body.token ?? ""), takeId = String(body.take_id ?? "");
  const { data: band } = await sb.from("bandroom_bands").select("id").eq("token", token).maybeSingle();
  if (!band) return json({ error: "band_not_found" }, 404);
  const key = Deno.env.get("ELEVENLABS_API_KEY");
  if (!key) return json({ error: "split_not_set_up" }, 503);
  if (!/^[0-9a-f-]{36}$/.test(takeId)) return json({ error: "not_found" }, 404);

  const { data: job, error } = await sb.rpc("bandroom_split_claim", { p_token: token, p_take: takeId });
  if (error) return json({ error: error.message }, 409);

  EdgeRuntime.waitUntil((async () => {
    const stored: string[] = [];
    try {
      const { data: file, error: dl } = await sb.storage.from("bandroom").download(job.path);
      if (dl || !file) throw new Error("download: " + dl?.message);
      const form = new FormData();
      form.append("file", new File([file], job.path.split("/").pop(), { type: job.mime || "audio/mpeg" }));
      form.append("stem_variation_id", "six_stems_v1");
      const res = await fetch("https://api.elevenlabs.io/v1/music/stem-separation?output_format=mp3_44100_128", { method: "POST", headers: { "xi-api-key": key }, body: form });
      if (!res.ok) throw new Error(`elevenlabs ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const files = (await unzip(new Uint8Array(await res.arrayBuffer()))).filter((f) => /\.(mp3|wav|m4a|ogg)$/i.test(f.name));
      if (!files.length) throw new Error("no stems came back");
      const rows = [];
      for (const f of files) {
        const path = `${job.storage_key}/${crypto.randomUUID()}.mp3`;
        const { error: up } = await sb.storage.from("bandroom").upload(path, f.data, { contentType: "audio/mpeg", cacheControl: "31536000" });
        if (up) throw new Error("store: " + up.message);
        stored.push(path);
        const part = partName(f.name);
        rows.push({ band_id: job.band_id, session_id: job.session_id, song_id: job.song_id, kind: "stem", title: part, part, path, mime: "audio/mpeg", bytes: f.data.length, duration: job.duration, start_offset: 0 });
      }
      const { error: ins } = await sb.from("bandroom_takes").insert(rows);
      if (ins) throw new Error("save: " + ins.message);
      await sb.from("bandroom_takes").update({ split: "done" }).eq("id", takeId);
    } catch (e) {
      console.error("split failed", String(e));
      if (stored.length) await sb.storage.from("bandroom").remove(stored);
      await sb.from("bandroom_takes").update({ split: "failed" }).eq("id", takeId);
      await sb.from("bandroom_splits").delete().eq("id", job.split_id); // a failed split doesn't use up the band's allowance
    }
  })());
  return json({ working: true }, 202);
});
