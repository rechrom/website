// Cloudflare may impose a browser cache TTL on scripts and binary assets.
// Serve one immutable SDK directory so relative worker and module imports
// always use the same build as the wasm file, including on repeat visits.
import { createHash } from 'node:crypto';
import { appendFile, copyFile, cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(root, 'dist');
const runtime = resolve(dist, 'runtime');
await rm(dist, { recursive: true, force: true });
await cp(resolve(root, 'public'), dist, { recursive: true });
await copyFile(resolve(root, 'relay/worker.mjs'), resolve(dist, '_worker.js'));
const revision = (await readFile(resolve(runtime, 'engine.txt'), 'utf8')).trim();
if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Expected a Rechrom revision');

// Hash nested SDK files by their URL paths, including the lazy DevTools pair.
const files = (await readdir(runtime, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile())
  .map(entry => relative(runtime, resolve(entry.parentPath, entry.name)).split(sep).join('/'))
  .filter(name => name !== 'engine.txt').sort();
const digest = createHash('sha256');
const binary = await readFile(resolve(runtime, 'rechrom.bin'));
const checksum = createHash('sha256').update(binary).digest('hex');
for (const name of files) {
  digest.update(name).update(name === 'rechrom.bin' ? binary : await readFile(resolve(runtime, name)));
}
// Leave the old 20-digit paths behind. Some browsers cached Pages' HTML
// fallback under those module URLs with a one-year immutable lifetime.
const version = digest.digest('hex').slice(0, 24);
const entries = await readdir(runtime);
await mkdir(resolve(runtime, version));
for (const name of entries) {
  if (name !== 'engine.txt') await rename(resolve(runtime, name), resolve(runtime, version, name));
}

// A request for a newer build may reach an older deployment during rollout.
// Only this deployment's actual SDK files qualify for immutable caching.
// Pages redirects client.html to its extensionless URL. Preserve the bytes
// at the final URL for the SDK's integrity check.
const sdkHeaders = files.filter(name => /\.(js|wasm|html)$/.test(name)).map(name =>
  `/runtime/${version}/${name.replace(/\.html$/, '')}\n  Cache-Control: public, max-age=31536000, immutable, no-transform\n`);
await appendFile(resolve(dist, '_headers'), '\n' + sdkHeaders.join('\n'));

const path = resolve(dist, 'index.html');
let html = await readFile(path, 'utf8');
html = html.replace('data-runtime="runtime/"',
  `data-runtime="runtime/${version}/" data-size="${binary.length}" data-sha256="${checksum}"`);
// A stylesheet link in a shadow root does not block paint. Ship the small
// browser UI stylesheet inside the template so even the first frame is styled.
const shellCSS = await readFile(resolve(dist, 'styles.css'), 'utf8');
html = html.replace('<link rel="stylesheet" href="styles.css">', () => '<style>\n' + shellCSS + '</style>');
const paths = html.matchAll(/(?:src|href)="([.\/\w-]+\.(?:css|js))"/g);
for (const [, asset] of paths) {
  const bytes = await readFile(resolve(dirname(path), asset));
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  html = html.replace('"' + asset + '"', '"' + asset + '?v=' + id + '"');
}
await writeFile(path, html);
console.log('Prepared Rechrom', revision, 'in runtime/' + version);
