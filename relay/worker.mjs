// Cloudflare Pages version of examples/browser-in-browser/relay.mjs.
// Keep this Worker on public-only egress, without private network bindings.
const ttlMs = 5 * 60_000;
const maxHead = 32 * 1024;
const maxUpload = 8 * 1024 * 1024;
const maxBody = 12 * 1024 * 1024;
const send = new Set(['accept', 'accept-language', 'user-agent', 'range', 'if-none-match',
  'if-modified-since', 'cookie', 'content-type', 'content-encoding', 'origin', 'referer', 'cache-control',
  'access-control-request-method', 'access-control-request-headers']);
const omit = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection',
  'proxy-authenticate', 'proxy-authorization', 'trailer', 'te', 'set-cookie', 'set-cookie2']);
const finish = (status, body = null, headers = {}) => new Response(body, {status, headers: {
  'Content-Type': 'application/octet-stream',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store', ...headers,
}});

function publicTarget(target, site) {
  if (!['https:', 'http:'].includes(target.protocol) || target.port || target.username || target.password) return false;
  const host = target.hostname.replace(/\.$/, '');
  if (host === site.hostname.replace(/\.$/, '') || host === 'rechrom.dev' || host === 'rechrom.com' || host.length > 253) return false;
  if (/(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|arpa|onion|invalid|test|rechrom-website\.pages\.dev)$/.test(host)) return false;
  const labels = host.split('.');
  return labels.length >= 2 && !/^\d+$/.test(labels.at(-1)) &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

// Cache only short-lived admission state. A missed or evicted grant expires
// the session. Neither the visitor address nor its token goes in a cache URL.
async function key(site, value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  const id = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  return new Request(new URL('/proxy/state/' + id, site));
}
async function remember(id, value, seconds) {
  await caches.default.put(id, new Response(String(value), {
    headers: {'Cache-Control': 'public, max-age=' + seconds},
  }));
}
// Best-effort per-location quotas. Cache writes are not atomic across isolates.
async function admit(site, visitor, kind, limit, windowSeconds) {
  const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
  const id = await key(site, [kind, visitor, bucket].join(':'));
  const prior = await caches.default.match(id);
  const count = prior ? Number(await prior.text()) : 0;
  if (count >= limit) return false;
  await remember(id, count + 1, windowSeconds + 5);
  return true;
}

// Use the zero-argument constructor also supported by older Pages projects.
function limitedBody(input, type) {
  const {readable, writable} = new TransformStream();
  // Workers can coalesce small origin chunks in the runtime. Forward the
  // first bytes immediately, then batch large document, JS and CSS bodies.
  // Keep event streams, media and other incremental responses unbuffered.
  const batch = /^(?:text\/(?:html|css|javascript)|application\/(?:javascript|ecmascript))(?:;|$)/i.test(type)
    && typeof globalThis.ReadableStreamBYOBReader?.prototype.readAtLeast === 'function';
  const reader = batch ? input.getReader({mode: 'byob'}) : input.getReader();
  const writer = writable.getWriter();
  async function copy() {
    let size = 0;
    while (true) {
      // Never wait for more than one byte over the limit. Let an HTML
      // parser start discovering resources while the first 64 KiB arrive.
      const length = Math.min(65536, maxBody - size + 1);
      const {value, done} = batch
        ? await reader.readAtLeast(size < 65536 ? 1 : length, new Uint8Array(length))
        : await reader.read();
      if (done) return writer.close();
      size += value.byteLength;
      if (size > maxBody) throw new Error('Page exceeds the demo size limit');
      await writer.write(value);
    }
  }
  copy().catch(error => Promise.allSettled([reader.cancel(), writer.abort(error)]));
  return readable;
}

async function exchange(request, site) {
  const encoded = request.headers.get('X-Rechrom-Exchange');
  if (!encoded || encoded.length > maxHead) return finish(400);
  const size = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size < 0) return finish(411);
  // workerd can expose an empty stream for the outer zero-byte POST.
  // Refuse an unframed upload without buffering it or dropping its data.
  if (!size && request.body && !(await request.body.getReader().read()).done) return finish(411);
  if (size > maxUpload) return finish(413);
  // Only the guest body can have a content coding. Forward its bytes
  // unchanged and do not accept a compressed exchange envelope.
  if (size && (!request.body || request.headers.has('content-encoding'))) return finish(400);
  let target, method;
  const headers = new Headers();
  try {
    const task = JSON.parse(atob(encoded));
    target = new URL(task.url);
    method = task.method;
    if (!publicTarget(target, site)) return finish(403);
    if (!['GET', 'HEAD', 'POST', 'OPTIONS'].includes(method)) return finish(405);
    if (size && method !== 'POST') return finish(400);
    const cookies = [];
    for (const [name, value] of task.headers) {
      if (typeof value !== 'string') return finish(400);
      const key = name.toLowerCase();
      if (key === 'cookie') cookies.push(value);
      else if (send.has(key)) headers.append(key, value);
    }
    if (cookies.length) headers.set('cookie', cookies.join('; '));
    headers.set('accept-encoding', 'identity');
    headers.append('cache-control', 'no-store');
  } catch { return finish(400); }

  // One hop per exchange. Only Rechrom handles redirects and guest cookies.
  // Never copy outer credentials or trust guest-supplied HTTP framing.
  try {
    const upstream = await fetch(target.href, {
      method, headers, body: size ? request.body : undefined, redirect: 'manual',
      cf: {cacheTtlByStatus: {'100-599': -1}}, signal: AbortSignal.timeout(25_000),
    });
    if (upstream.body && Number(upstream.headers.get('content-length')) > maxBody) {
      await upstream.body?.cancel();
      return finish(413);
    }
    const fields = [...upstream.headers].filter(([name]) => !omit.has(name.toLowerCase()));
    // A comma may be part of Expires. Keep each cookie as its own guest
    // response field and never set it on the outer rechrom.dev response.
    const cookies = upstream.headers.getSetCookie?.() ?? upstream.headers.getAll('Set-Cookie');
    for (const value of cookies) fields.push(['set-cookie', value]);
    const meta = btoa(JSON.stringify({status: upstream.status, statusText: upstream.statusText, headers: fields}));
    if (meta.length > maxHead) {
      await upstream.body?.cancel();
      return finish(502);
    }
    const body = upstream.body ? limitedBody(upstream.body, upstream.headers.get('content-type')) : null;
    return finish(200, body, {'X-Rechrom-Exchange': meta});
  } catch (error) { return finish(error.name === 'TimeoutError' ? 504 : 502); }
}

async function relay(request, site) {
  const origin = request.headers.get('Origin');
  const source = request.headers.get('Sec-Fetch-Site');
  const mode = request.headers.get('Sec-Fetch-Mode');
  if (origin !== site.origin || source !== 'same-origin' || mode !== 'same-origin') return finish(403);
  const visitor = request.headers.get('CF-Connecting-IP');
  if (!visitor) return finish(403);
  const route = request.method + ' ' + site.pathname;
  if (route === 'POST /proxy/session') {
    if (!await admit(site, visitor, 'open', 10, 60)) return finish(429);
    const token = crypto.randomUUID();
    await remember(await key(site, visitor + ':' + token), Date.now() + ttlMs, ttlMs / 1000);
    return finish(201, JSON.stringify({token, ttlMs}), {'Content-Type': 'application/json'});
  }
  const token = request.headers.get('X-Rechrom-Session');
  if (!token || token.length !== 36) return finish(410);
  const id = await key(site, visitor + ':' + token);
  if (route === 'DELETE /proxy/session') {
    await caches.default.delete(id);
    return finish(204);
  }
  if (route !== 'POST /proxy/exchange') return finish(404);
  const lease = await caches.default.match(id);
  const expires = lease && Number(await lease.text());
  const now = Date.now();
  if (!(expires > now)) return finish(410, null, {'X-Rechrom-Error': 'lease-expired'});
  // Limit bursts without exhausting a page's allowance as it loads more images.
  if (!await admit(site, visitor, 'exchange', 100, 1)) return finish(429);
  // Renew active sessions on an existing request. Idle tabs make no calls.
  if (expires - now < ttlMs / 2) await remember(id, now + ttlMs, ttlMs / 1000);
  return exchange(request, site);
}

export default {
  async fetch(request, env) {
    const site = new URL(request.url);
    if (!site.pathname.startsWith('/proxy/')) return env.ASSETS.fetch(request);
    try { return await relay(request, site); }
    catch { return finish(503); }
  },
};
