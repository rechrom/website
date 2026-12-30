// Copy the Web host and its matching Wasm from one trusted Rechrom build.
// This keeps site previews and deployments independent of the Rust toolchain.
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const source = process.argv[2];
if (!source) throw new Error('Pass the path to the Rechrom target/web directory.');
const target = fileURLToPath(new URL('../public/runtime/', import.meta.url));
const wasm = await readFile(resolve(source, 'rechrom.wasm'));
const module = new WebAssembly.Module(wasm);
const entries = new Set(WebAssembly.Module.exports(module).map(e => e.name));
for (const name of ['install_devtools', 'memory_usage', 'memory_open', 'memory_reply', 'memory_close']) {
  if (!entries.has(name)) throw new Error('Missing ' + name + '. Build the Web SDK with --devtools-ui --memory-ui.');
}
const imports = WebAssembly.Module.imports(module);
if (imports.some(i => i.module === 'scriptruntime')) throw new Error('Use the QuickJS build.');
const compressed = brotliCompressSync(wasm, { params: {
  [constants.BROTLI_PARAM_QUALITY]: 11,
  [constants.BROTLI_PARAM_LGWIN]: 24,
  [constants.BROTLI_PARAM_SIZE_HINT]: wasm.byteLength,
} });
if (compressed.byteLength > 25 * 1024 * 1024) throw new Error('Packed engine exceeds the Pages file size limit.');
const hosts = ['rechrom', 'fonts', 'images', 'memory', 'text_codec', 'text_input', 'worker', 'wasi'];
if (imports.some(i => i.module === 'intl')) hosts.push('intl');
if (imports.some(i => i.module === 'audio')) hosts.push('audio');
if (imports.some(i => i.module === 'video')) hosts.push('video');

await mkdir(resolve(target, 'devtools'), { recursive: true });
await mkdir(resolve(target, 'memory'), { recursive: true });
for (const host of hosts) {
  await copyFile(resolve(source, host + '.js'), resolve(target, host + '.js'));
}
// Fetch verifies these exact bytes against the hashes embedded in rechrom.js.
for (const file of ['devtools/backend.wasm', 'devtools/client.html', 'memory/client.html']) {
  await copyFile(resolve(source, file), resolve(target, file));
}
const decoder = fileURLToPath(new URL('../node_modules/brotli-dec-wasm/', import.meta.url));
await copyFile(new URL('./brotli-worker.mjs', import.meta.url), resolve(target, 'brotli-worker.js'));
for (const file of ['brotli_dec_wasm.js', 'brotli_dec_wasm_bg.wasm']) {
  await copyFile(resolve(decoder, 'pkg', file), resolve(target, file));
}
await copyFile(resolve(decoder, 'LICENSE-MIT.txt'), resolve(target, 'brotli-license.txt'));
await writeFile(resolve(target, 'rechrom.bin'), compressed);
console.log('Packed Rechrom Web:', wasm.length, 'bytes ->', compressed.length, 'bytes');
