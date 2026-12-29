// Copy the Web host and its matching Wasm from one trusted Rechrom build.
// This keeps site previews and deployments independent of the Rust toolchain.
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const source = process.argv[2];
if (!source) throw new Error('Pass the path to the Rechrom target/web directory.');
const target = fileURLToPath(new URL('../public/runtime/', import.meta.url));
const wasm = await readFile(resolve(source, 'rechrom.wasm'));
if (!WebAssembly.validate(wasm)) throw new Error('Invalid WebAssembly module');
const compressed = gzipSync(wasm, { level: 9 });
if (compressed.byteLength > 25 * 1024 * 1024) throw new Error('Packed engine exceeds the Pages file size limit.');
const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm));
const hosts = ['rechrom', 'fonts', 'images', 'text_input', 'worker', 'wasi'];
if (imports.some(i => i.module === 'intl')) hosts.push('intl');
if (imports.some(i => i.module === 'scriptruntime')) throw new Error('Use the QuickJS build.');

await mkdir(target, { recursive: true });
for (const host of hosts) {
  await copyFile(resolve(source, host + '.js'), resolve(target, host + '.js'));
}
await writeFile(resolve(target, 'rechrom.bin'), compressed);
console.log('Packed Rechrom Web:', wasm.length, 'bytes ->', compressed.length, 'bytes');
