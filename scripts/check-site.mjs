import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../public');
const runtime = resolve(root, 'runtime');
const files = [];
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (path === runtime) continue;
    if (entry.isDirectory()) await collect(path);
    else files.push(path);
  }
}
await collect(root);
let references = 0;
let idCount = 0;
for (const path of files.filter(path => /\.(html|css|svg)$/.test(path))) {
  const source = (await readFile(path, 'utf8')).replace(/url\(\s*(["'])data:[\s\S]*?\1\s*\)/g, '');
  const ids = [...source.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate IDs in ${path}`);
  idCount += ids.length;
  const pattern = path.endsWith('.css')
    ? /url\(\s*["']?([^\s)"']+)["']?\s*\)/g
    : /\b(?:src|href)="([^"]+)"/g;
  const values = [...source.matchAll(pattern)].map(match => match[1]);
  for (const value of values) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) continue;
    if (value.startsWith('#')) {
      if (path.endsWith('.html') && !ids.includes(value.slice(1))) {
        throw new Error(`Missing anchor ${value}`);
      }
      continue;
    }
    const name = decodeURIComponent(value.split(/[?#]/)[0]);
    if (!name) continue;
    const resource = name.startsWith('/') ? resolve(root, '.' + name) : resolve(dirname(path), name);
    const target = name.endsWith('/') ? resolve(resource, 'index.html') : resource;
    const within = relative(root, target);
    if (within.startsWith('..' + sep) || within === '..') throw new Error(`Asset escapes public: ${value}`);
    if (!(await stat(target)).isFile()) throw new Error(`Missing asset ${value}`);
    references++;
  }
}
console.log(`Site checked: ${files.length} files, ${references} asset references, ${idCount} IDs.`);

// The runtime is loaded dynamically and does not appear in the HTML asset list.
const { brotliDecompressSync } = await import('node:zlib');
const packed = await readFile(resolve(runtime, 'rechrom.bin'));
const wasm = brotliDecompressSync(packed);
if (!WebAssembly.validate(wasm)) throw new Error('Invalid Rechrom Web build');
const module = new WebAssembly.Module(wasm);
const required = ['rechrom', 'worker', 'wasi', 'memory', 'text_codec', 'text_input', 'fonts', 'images', 'brotli-worker', 'brotli_dec_wasm'];
if (WebAssembly.Module.imports(module).some(i => i.module === 'intl')) required.push('intl');
if (WebAssembly.Module.imports(module).some(i => i.module === 'audio')) required.push('audio');
if (WebAssembly.Module.imports(module).some(i => i.module === 'video')) required.push('video');
for (const host of required) {
  if (!(await stat(resolve(runtime, host + '.js'))).isFile()) throw new Error('Missing host: ' + host);
}
await stat(resolve(runtime, 'brotli_dec_wasm_bg.wasm'));
const backend = new WebAssembly.Module(await readFile(resolve(runtime, 'devtools/backend.wasm')));
if (!WebAssembly.Module.exports(backend).some(e => e.name === 'run_session')) {
  throw new Error('Missing standalone DevTools backend entry point');
}
if (!(await stat(resolve(runtime, 'devtools/client.html'))).size) throw new Error('Empty DevTools client');
if (!(await stat(resolve(runtime, 'memory/client.html'))).size) throw new Error('Empty Memory client');
await stat(resolve(root, 'index.html'));
// Without a top-level 404, Cloudflare Pages serves index.html for missing modules.
await stat(resolve(root, '404.html'));
const headers = await readFile(resolve(root, '_headers'), 'utf8');
if (headers.includes('/runtime/:build/*')) throw new Error('Use exact SDK paths in stage.mjs');
for (const header of ['Cross-Origin-Opener-Policy: same-origin', 'Cross-Origin-Embedder-Policy: require-corp']) {
  if (!headers.includes(header)) throw new Error('Missing isolation header: ' + header);
}
console.log('Validated Rechrom Web and cross-origin isolation headers.');
