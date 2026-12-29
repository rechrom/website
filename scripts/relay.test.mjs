import assert from 'node:assert/strict';
import test from 'node:test';
import relay from '../relay/worker.mjs';

const site = 'https://rechrom.dev';
function request(path, token, task, overrides = {}) {
  const headers = {
    origin: site, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin',
    'cf-connecting-ip': '192.0.2.1', cookie: 'host=private', ...overrides,
  };
  if (token) headers['x-rechrom-session'] = token;
  if (task) headers['x-rechrom-exchange'] = btoa(JSON.stringify(task));
  return relay.fetch(new Request(site + '/proxy/' + path, {
    method: path === 'session' && token ? 'DELETE' : 'POST', headers,
  }), {});
}

test('read-only Pages relay keeps the browser in charge of navigation', async t => {
  const cache = new Map();
  globalThis.caches = {default: {
    put: (key, response) => cache.set(key.url, response),
    match: key => cache.get(key.url)?.clone(),
    delete: key => cache.delete(key.url),
  }};
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('moved', {
    status: 302, statusText: 'Found',
    headers: {location: 'https://example.net/next', 'set-cookie': 'private=1'},
  }));
  assert.equal((await request('session', null, null, {origin: 'https://example.org'})).status, 403);
  const opened = await request('session');
  assert.equal(opened.status, 201);
  const {token} = await opened.json();
  const task = {url: 'https://example.org/', method: 'GET', headers: [
    ['accept', 'text/html'], ['cookie', 'guest=private'], ['authorization', 'private'],
  ]};
  assert.equal((await request('exchange', token, task, {'cf-connecting-ip':'192.0.2.2'})).status, 410);
  for (const url of ['http://localhost/', 'http://127.0.0.1/', 'https://[::1]/', 'https://svc.internal/',
    'https://user@example.org/', 'https://example.org:8080/', site]) {
    assert.equal((await request('exchange', token, {...task, url})).status, 403);
  }
  assert.equal((await request('exchange', token, {...task, method:'POST'})).status, 405);
  assert.equal(upstream.mock.callCount(), 0);
  const response = await request('exchange', token, task);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'moved');
  const meta = JSON.parse(atob(response.headers.get('x-rechrom-exchange')));
  assert.equal(meta.status, 302);
  assert.equal(meta.statusText, 'Found');
  assert.equal(new Headers(meta.headers).get('location'), 'https://example.net/next');
  assert.equal(new Headers(meta.headers).has('set-cookie'), false);
  assert.equal(upstream.mock.callCount(), 1);
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, task.url);
  assert.equal(options.redirect, 'manual');
  assert.equal(options.headers.has('cookie'), false);
  assert.equal(options.headers.has('authorization'), false);
  assert.equal((await request('session', token)).status, 204);
  assert.equal((await request('exchange', token, task)).status, 410);
  for (let i = 0; i < 12; i++) await request('session');
  assert.equal((await request('session')).status, 429);
});
