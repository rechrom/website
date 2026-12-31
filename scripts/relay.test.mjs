import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import relay from '../relay/worker.mjs';

const site = 'https://rechrom.dev';
function request(path, token, task, overrides = {}, body) {
  const headers = {
    origin: site, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin',
    'cf-connecting-ip': '192.0.2.1', cookie: 'host=private', ...overrides,
  };
  if (token) headers['x-rechrom-session'] = token;
  if (task) headers['x-rechrom-exchange'] = btoa(JSON.stringify(task));
  return relay.fetch(new Request(site + '/proxy/' + path, {
    method: path === 'session' && token ? 'DELETE' : 'POST', headers, body, duplex: 'half',
  }), {});
}

function freshCache() {
  const cache = new Map();
  globalThis.caches = {default: {
    put: (key, response) => cache.set(key.url, response),
    match: key => cache.get(key.url)?.clone(),
    delete: key => cache.delete(key.url),
  }};
}

test('only the guest receives individual cookies and navigation headers', async t => {
  freshCache();
  const cookies = ['a=1; Secure; HttpOnly', 'b=2; Expires=Thu, 31 Dec 2037 23:59:59 GMT'];
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('moved', {
    status: 302, statusText: 'Found',
    headers: [['location', 'https://example.net/next'], ...cookies.map(v => ['set-cookie', v])],
  }));
  assert.equal((await request('session', null, null, {origin: 'https://example.org'})).status, 403);
  const opened = await request('session');
  assert.equal(opened.status, 201);
  const {token} = await opened.json();
  const task = {url: 'https://example.org/', method: 'GET', headers: [
    ['accept', 'text/html'], ['cookie', 'a=1'], ['Cookie', 'b=2'], ['authorization', 'private'],
    ['referer', 'https://example.org/start'], ['X-Rechrom-Session', 'not-for-upstream'],
  ]};
  assert.equal((await request('exchange', token, task, {'cf-connecting-ip':'192.0.2.2'})).status, 410);
  for (const url of ['http://localhost/', 'http://127.0.0.1/', 'https://[::1]/', 'https://svc.internal/',
    'https://user@example.org/', 'https://example.org:8080/', site]) {
    assert.equal((await request('exchange', token, {...task, url})).status, 403);
  }
  assert.equal((await request('exchange', token, {...task, method:'DELETE'})).status, 405);
  assert.equal(upstream.mock.callCount(), 0);
  const response = await request('exchange', token, task);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'moved');
  const meta = JSON.parse(atob(response.headers.get('x-rechrom-exchange')));
  assert.equal(meta.status, 302);
  assert.equal(meta.statusText, 'Found');
  assert.equal(new Headers(meta.headers).get('location'), 'https://example.net/next');
  assert.deepEqual(meta.headers.filter(([key]) => key === 'set-cookie').map(([, v]) => v), cookies);
  assert.equal(response.headers.has('set-cookie'), false);
  assert.equal(upstream.mock.callCount(), 1);
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, task.url);
  assert.equal(options.redirect, 'manual');
  assert.equal(options.headers.get('cookie'), 'a=1; b=2');
  assert.equal(options.headers.get('referer'), 'https://example.org/start');
  assert.equal(options.headers.has('x-rechrom-session'), false);
  assert.equal(options.headers.has('authorization'), false);
  assert.equal((await request('session', token)).status, 204);
  assert.equal((await request('exchange', token, task)).status, 410);
  for (let i = 0; i < 12; i++) await request('session');
  assert.equal((await request('session')).status, 429);
});

test('guest preflights and bounded POSTs use only guest metadata and the actual upload', async t => {
  freshCache();
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 204}));
  const {token} = await (await request('session')).json();
  const task = {url: 'https://example.net/submit', method: 'POST', headers: [
    ['content-type', 'application/x-www-form-urlencoded'], ['origin', 'https://example.org'],
    ['host', 'example.com'], ['content-length', '5000'],
  ]};
  const bytes = new TextEncoder().encode('q=Rechrom+Web');
  const send = (task, size) => request('exchange', token, task,
    size === undefined ? {} : {'content-length': String(size)}, bytes);
  assert.equal((await send(task)).status, 411);
  assert.equal((await send(task, 8 * 1024 * 1024 + 1)).status, 413);
  assert.equal((await send({...task, method:'GET'}, bytes.length)).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  const preflight = {...task, method:'OPTIONS', headers:[
    ['origin', 'https://example.org'], ['access-control-request-method', 'POST'],
    ['access-control-request-headers', 'content-type'],
  ]};
  const empty = new ReadableStream({start(controller) { controller.close(); }});
  assert.equal((await request('exchange', token, preflight, {'content-length': '0'}, empty)).status, 200);
  const pre = upstream.mock.calls[0].arguments[1];
  assert.equal(pre.method, 'OPTIONS');
  assert.equal(pre.headers.get('access-control-request-method'), 'POST');
  assert.equal(pre.headers.get('access-control-request-headers'), 'content-type');
  assert.equal(pre.body, undefined);
  assert.equal((await send(task, bytes.length)).status, 200);
  const post = upstream.mock.calls[1].arguments[1];
  assert.equal(post.method, 'POST');
  assert.equal(post.headers.get('origin'), 'https://example.org');
  assert.equal(post.headers.get('content-type'), 'application/x-www-form-urlencoded');
  for (const field of ['cookie', 'host', 'content-length', 'authorization', 'x-rechrom-session']) {
    assert.equal(post.headers.has(field), false);
  }
  assert.equal(await new Response(post.body).text(), 'q=Rechrom+Web');
});

test('compressed guest uploads keep their content coding inside the exchange', async t => {
  freshCache();
  const source = await readFile(new URL('../public/script.js', import.meta.url), 'utf8');
  const bytes = gzipSync('{"query":"hello"}');
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 204}));
  const fetch = async (path, options) => {
    if (path === '/proxy/session') return request('session');
    const task = JSON.parse(atob(options.headers['X-Rechrom-Exchange']));
    assert.equal(new Headers(task.headers).get('content-encoding'), 'gzip');
    assert.equal(new Headers(options.headers).has('content-encoding'), false);
    const size = {'content-length': String(options.body.byteLength)};
    const token = options.headers['X-Rechrom-Session'];
    const outer = await request('exchange', token, task, {...size, 'content-encoding': 'gzip'}, bytes);
    assert.equal(outer.status, 400);
    return request('exchange', token, task, size, options.body);
  };
  const client = runInNewContext(source + '\ncreateRelay()', {
    shouldEmbed: () => false, window: {}, fetch, AbortSignal, btoa, atob,
  });
  const response = await client.start({method:'POST', url:'https://example.org/', body:bytes,
    signal:new AbortController().signal,
    headers:[['Content-Type','application/json'], ['Content-Encoding','gzip']],
  });
  assert.equal(response.status, 204);
  assert.equal(upstream.mock.callCount(), 1);
  const post = upstream.mock.calls[0].arguments[1];
  assert.equal(post.headers.get('content-encoding'), 'gzip');
  assert.equal(post.headers.get('content-type'), 'application/json');
  assert.deepEqual(Buffer.from(await new Response(post.body).arrayBuffer()), bytes);
});

test('exchange limits apply per visitor and reset each second within a minute', async t => {
  freshCache();
  let now = 60_000;
  t.mock.method(Date, 'now', () => now);
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 204}));
  const {token} = await (await request('session')).json();
  const other = await (await request('session')).json();
  const task = {url: 'https://example.org/image', method: 'GET', headers: []};
  for (let i = 0; i < 100; i++) {
    assert.equal((await request('exchange', token, task)).status, 200);
  }
  now += 999;
  assert.equal((await request('exchange', other.token, task)).status, 429);
  assert.equal(upstream.mock.callCount(), 100);
  now++;
  for (let i = 0; i < 100; i++) {
    assert.equal((await request('exchange', token, task)).status, 200);
  }
  assert.equal(upstream.mock.callCount(), 200);
});

test('active visits renew the lease and idle expiry rejects before forwarding', async t => {
  freshCache();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 410}));
  const {token, ttlMs} = await (await request('session')).json();
  const task = {url: 'https://example.org/', method: 'POST', headers: []};
  for (let step = 0; step < 2; step++) {
    now += ttlMs * 0.75;
    const r = await request('exchange', token, task);
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(atob(r.headers.get('x-rechrom-exchange'))).status, 410);
  }
  now += ttlMs;
  const expired = await request('exchange', token, task);
  assert.equal(expired.status, 410);
  assert.equal(expired.headers.get('x-rechrom-error'), 'lease-expired');
  assert.equal(upstream.mock.callCount(), 2);
});

test('a POST is retried only on explicit pre-forwarding lease rejection', async () => {
  const source = await readFile(new URL('../public/script.js', import.meta.url), 'utf8');
  const bytes = new TextEncoder().encode('q=Rechrom+Web');
  let sessions = 0, exchanges = 0;
  const fetch = async (path, options) => {
    assert.equal(options.credentials, 'omit');
    if (path === '/proxy/session') return Response.json({token: String(++sessions)});
    assert.equal(path, '/proxy/exchange');
    assert.equal(options.headers['X-Rechrom-Session'], String(sessions));
    const task = JSON.parse(atob(options.headers['X-Rechrom-Exchange']));
    assert.equal(task.method, 'POST');
    assert.deepEqual(task.headers, [['cookie', 'a=1'], ['content-type', 'text/plain']]);
    assert.deepEqual(options.body, bytes);
    exchanges++;
    if (exchanges === 1) return new Response(null, {status:410, headers:{'X-Rechrom-Error':'lease-expired'}});
    if (exchanges === 2) return new Response(null, {headers:{
      'X-Rechrom-Exchange': btoa(JSON.stringify({status:410, headers:[]})),
    }});
    if (exchanges === 3) return new Response(null, {status:410});
    throw new TypeError('upstream timeout');
  };
  const client = runInNewContext(source + '\ncreateRelay()', {
    shouldEmbed: () => false, window: {}, fetch, AbortSignal, btoa, atob,
  });
  const send = () => client.start({method:'POST', url:'https://example.org/', body:bytes,
    signal:new AbortController().signal,
    headers:[['cookie','a=1'], ['content-type','text/plain'], ['authorization','private']],
  });
  assert.equal((await send()).status, 410);
  assert.equal(sessions, 2);
  assert.equal(exchanges, 2);
  await assert.rejects(send(), /exchange failed/);
  await assert.rejects(send(), /upstream timeout/);
  assert.equal(exchanges, 4);
  assert.equal(sessions, 2);
});

test('Workers batch large scripts without losing the tail or weakening the size limit', async t => {
  freshCache();
  const {token} = await (await request('session')).json();
  const task = {url: 'https://example.org/bundle.js', method: 'GET', headers: []};
  const reads = [];
  // The fixture queues the entire response up front. A BYOB read fills
  // the supplied view until the partial final read, as in Workers.
  const proto = ReadableStreamBYOBReader.prototype;
  proto.readAtLeast = function(min, view) {
    reads.push(min);
    return this.read(view);
  };
  t.after(() => { delete proto.readAtLeast; });
  let type = 'application/javascript; charset=utf-8';
  let bytes = new Uint8Array(3 * 65536 + 13).map((_, i) => i % 251);
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes, {headers: {'Content-Type': type}}));
  const send = async () => (await request('exchange', token, task)).arrayBuffer();
  assert.deepEqual(new Uint8Array(await send()), bytes);
  assert.equal(reads[0], 1);
  assert.ok(reads.includes(65536));
  reads.length = 0;
  type = 'text/event-stream';
  assert.deepEqual(new Uint8Array(await send()), bytes);
  assert.equal(reads.length, 0);
  type = 'text/html';
  bytes = new Uint8Array(12 * 1024 * 1024 + 1);
  await assert.rejects(send(), /size limit/);
});
