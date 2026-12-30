// Talks to the Bandroom backend (Supabase: Postgres functions, storage, two edge functions).
// The key below is the public, browser-safe one. All access rules live on the server.
export const CONFIG = {
  url: 'https://epvpekylasvxoipxyvku.supabase.co',
  key: 'sb_publishable_TLoH_YF1GCoDR4ts-hPLnQ_N12xZ-YT',
  bucket: 'bandroom',
  maxUploadBytes: 200 * 1024 * 1024,
};

export class ApiError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

const headers = () => ({ apikey: CONFIG.key, Authorization: 'Bearer ' + CONFIG.key, 'Content-Type': 'application/json' });

// A server that times out answers without the headers browsers need, so it looks just like a lost
// connection. The phone knows whether it is online, which tells the two apart.
const unreachable = () => new ApiError(navigator.onLine === false ? 'offline' : 'server_down', 0);

async function post(url, body, limitMs = 60000) {
  let res;
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), limitMs);
  try { res = await fetch(url, { method: 'POST', headers: headers(), body: JSON.stringify(body), signal: stop.signal }); }
  catch { throw unreachable(); }
  finally { clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.status >= 500 && !(data && data.error)) throw new ApiError('server_down', res.status);
  if (!res.ok) throw new ApiError((data && (data.message || data.error)) || 'server_error', res.status);
  return data;
}

/** Calls a bandroom_<name> database function. */
export async function rpc(name, args) {
  const url = `${CONFIG.url}/rest/v1/rpc/bandroom_${name}`;
  if (!READS.has(name)) return post(url, args);
  for (let i = 0; ; i++) { // reads are safe to repeat, so ride out a hiccup
    try { return await post(url, args, 15000); }
    catch (e) { if (i >= 2 || e.code !== 'server_down') throw e; await new Promise((r) => setTimeout(r, 1000 + 2000 * i)); }
  }
}
const READS = new Set(['state', 'events', 'take', 'peek', 'stems']);
/** Calls a bandroom-<name> edge function. */
export const fn = (name, body) => post(`${CONFIG.url}/functions/v1/bandroom-${name}`, body);

// Recordings are private. Band members get listening links that last 12 hours; requests made together share one call.
const links = new Map();
let queue = null;
export function fileUrl(token, path) {
  const hit = links.get(path);
  if (hit && hit.until > Date.now()) return Promise.resolve(hit.url);
  if (!queue || queue.token !== token) {
    const q = (queue = { token, paths: new Set() });
    q.done = new Promise((r) => setTimeout(r, 25)).then(() => { if (queue === q) queue = null; return fn('files', { action: 'urls', token, paths: [...q.paths] }); })
      .then((r) => { for (const [p, u] of Object.entries(r.urls)) links.set(p, { url: `${CONFIG.url}/storage/v1${u}`, until: Date.now() + 9 * 3600e3 }); });
  }
  queue.paths.add(path);
  return queue.done.then(() => { const l = links.get(path); if (!l) throw new ApiError('not_found', 404); return l.url; });
}
/** The same link, but it saves to the phone under a readable name. */
export const downloadUrl = async (token, path, name) => `${await fileUrl(token, path)}&download=${encodeURIComponent(name.replace(/[^\p{L}\p{N} ._()-]+/gu, '').trim() + '.' + path.split('.').pop())}`;

/** Uploads a recording through a one-time link. Resolves with the stored path. */
export async function uploadRecording(token, blob, ext, mime, onProgress) {
  const sign = await fn('files', { action: 'sign', token, ext, size: blob.size });
  const url = `${CONFIG.url}/storage/v1/object/upload/sign/${CONFIG.bucket}/${sign.path}?token=${encodeURIComponent(sign.upload_token)}`;
  const file = new File([blob], 'take.' + ext, { type: mime });
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('apikey', CONFIG.key);
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status === 413 ? 'too_big' : 'upload_failed', xhr.status)));
    xhr.onerror = () => reject(unreachable());
    const form = new FormData();
    form.append('cacheControl', '31536000');
    form.append('', file);
    xhr.send(form);
  });
  return sign.path;
}
