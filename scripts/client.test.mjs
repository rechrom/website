import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = await readFile(new URL('../public/client.js', import.meta.url), 'utf8');
const { isRechrom, shouldEmbed } = runInNewContext(script + '\n({ isRechrom, shouldEmbed })');
const supported = {
  Worker: class {}, SharedArrayBuffer, WebAssembly, Promise, DecompressionStream,
  crossOriginIsolated: true, navigator: {userAgent: 'Mozilla/5.0 Chrome/154.0.0.0 Safari/537.36'},
};

test('product tokens and low entropy brands both prevent another browser', () => {
  for (const navigator of [
    {userAgent: 'Rechrom/1'},
    {userAgent: 'Mozilla/5.0 (WebAssembly) Chrome/154.0.0.0 Safari/537.36 Rechrom/154.0.0.0'},
    {userAgent: 'Mozilla/5.0 Chrome/154.0.0.0 Mobile Safari/537.36 Rechrom/154.0.0.0 App/1'},
    {userAgent: 'Mozilla/5.0 HeadlessChrome/154.0.0.0 Safari/537.36 Rechrom/154.0.0.0'},
    {userAgent: 'Mozilla/5.0', userAgentData: {brands: [{brand: 'Chromium'}, {brand: 'Rechrom'}]}},
  ]) {
    assert.equal(isRechrom(navigator), true);
    assert.equal(shouldEmbed({...supported, navigator}), false);
  }
});

test('regular browsers can launch the Web build and hashes cannot impersonate Rechrom', () => {
  for (const userAgent of [supported.navigator.userAgent, 'OtherRechrom/1', 'Rechrom/x', 'Rechrom/2bad', 'Chrome/154']) {
    const navigator = {userAgent, userAgentData: {brands: [{brand: 'Chromium'}]}};
    assert.equal(isRechrom(navigator), false);
    assert.equal(shouldEmbed({...supported, navigator, location: {hash: '#live'}}), true);
  }
});

test('unsupported hosts go straight to the product page', () => {
  for (const key of ['crossOriginIsolated', 'SharedArrayBuffer', 'Worker', 'WebAssembly', 'DecompressionStream']) {
    assert.equal(shouldEmbed({...supported, [key]: undefined}), false);
  }
  assert.equal(shouldEmbed({...supported, Promise: {}}), false);
});
