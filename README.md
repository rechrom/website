# Rechrom website

The root URL serves both views. Ordinary browsers start Rechrom Web in a canvas.
The first tab visits the same URL. Rechrom renders the product overview
directly, with no second engine download. The page recognizes a
`Rechrom/<version>` token or a matching User-Agent Client Hint brand in
the guest navigator. A URL fragment cannot enable the "already using" message.

The host uses the SDK's default startup heap reservation. This lets WASI
grow memory before spawning rendering workers and still grow on demand
later. The reservation is separate from the compressed download size.
After 15 seconds visitors can leave a slow startup for the static overview.
The timeout measures two minutes without download, startup or page progress.

The published HTML includes the compressed engine's length and SHA-256.
The loader bypasses the HTTP cache for the binary and saves only verified
bytes in a single Cache Storage entry. It rechecks the entry before reuse.
If storage is unavailable the engine still runs from the download.
When the host lacks native Brotli streams, a temporary Worker decodes the
package and transfers the output buffer. It terminates before engine startup
and also on decode failure or cancellation, releasing the decoder's heap.
Each page load makes at most one engine GET. A failed download shows the
stage and error immediately. Retry or refresh to start a new download.
Copy error adds the build identifier for a bug report. Nothing is sent
automatically.

The top-level `404.html` disables the Pages fallback to the homepage for
missing assets. During a rollout an older deployment can receive a request
for a newer module. Only the SDK files present in each build get immutable
cache headers. The binary uses the verified cache described above.

Browsers without the required WebAssembly and isolation features see "Meet Rechrom." The same page works with JavaScript disabled.
UA detection controls presentation only. A custom SDK `userAgent` replaces
the default identity, so a custom browser may opt out of the Rechrom wording.

Live site: https://rechrom.dev/

Cloudflare Pages fallback: https://rechrom-website.pages.dev/

Production is hosted on Cloudflare Pages. The GitHub Actions workflow requires the two deployment secrets described below.

## Development

Use Node.js 22+, Python 3 and rustup. Clone the [engine](https://github.com/rechrom/rechrom)
beside this checkout. The build script uses the engine's pinned Rust toolchain
and Binaryen 130 to build the default Web SDK with DevTools and Memory.
The site uses the standard Web API preset, including host Intl, SVG DOM,
font loading, DOM geometry, Web Animations, Canvas 2D and HTML media playback.
Guest pages omit DedicatedWorker, IndexedDB, WebAssembly, SubtleCrypto,
Web Audio, WebGL and WebGPU. The outer site still uses Workers, WebAssembly
and SHA-256 for the engine download and startup.
Bitmap images use the host's ImageDecoder or Canvas. The media player
uses WebCodecs for video and compressed audio where supported, with PCM
and ALAC in the engine. Audio output uses the host's AudioContext and
follows its autoplay policy. Interacting with the canvas resumes suspended audio.
The build installs the threaded WASI target for the engine and the separate
`wasm32-wasip1` target for the Rust CDP backend. The SDK, Brotli-compressed
engine and on-demand DevTools and Memory assets go in `public/runtime/`. Git ignores these files.

Choose DevTools in the site header or Developer tools in the embedded
browser menu. F12 also works before the first canvas click if the outer
browser forwards it. The first request loads `devtools/backend.wasm` and
`devtools/client.html` from the same versioned SDK directory. Keep both
files byte-for-byte intact for the SDK's integrity checks.

The value next to DevTools shows live heap blocks in the embedded engine.
Host allocations such as compiled code and canvas backing stores are
outside this budget. The system can terminate the page before it fills.
Its fill indicates the share of the heap budget in use. The fill turns amber
at 75% and red at 90%. Click the value to load `memory/client.html` in the
same sidebar, independently of the inspector. The header requests just one
counter while visible and reuses the panel's samples when available.
The estimate includes reusable pool space and room to grow. Fragmentation
and allocator overhead can reduce usable space.

```sh
npm ci --ignore-scripts
git clone --depth=1 https://github.com/rechrom/rechrom.git ../rechrom
npm run build:web -- ../rechrom
npm run check
npm run dev
```

If you have already built the matching SDK with `--devtools-ui --memory-ui`, use `npm run pack:web -- ../rechrom/target/web`.
The local server at http://localhost:4317 sends the isolation headers in
`public/_headers`. To work on the overview alone, use a Rechrom browser or a regular static server without the isolation headers.

Run `CHROMIUM=/path/to/chromium python3 scripts/smoke.py` with Python Playwright
installed. It checks both homepage modes, revisits the homepage in the actual
WebAssembly browser, follows a cross-origin redirect and checks inline SVG
styles, WebCodecs VP9 support and the default APIs using local exchange fixtures.

## Visiting other sites

The homepage uses the per-browser transport protocol from
[`examples/browser-in-browser`](https://github.com/rechrom/rechrom/tree/main/examples/browser-in-browser).
Same-origin pages and the SDK are static files. Only `/proxy/*` runs the
Cloudflare Pages Worker. The first external request opens a short-lived
session. Rechrom handles each HTTP status, redirect and document in its own
tab. The host does not intercept favorites or open external browser tabs.

The relay accepts GET, HEAD, POST and OPTIONS for public HTTP(S) domain names
on default ports. Rechrom sends each external URL, selected guest headers
(including cookies, Origin and Referer) and any form body through Cloudflare.
Each Set-Cookie field travels separately inside the response envelope so
Rechrom can apply cookie rules to the next hop. The relay omits host cookies
and authorization headers. Avoid login and sensitive data in this demo.
Upstream sites may show verification pages. Keep the Worker on public-only
egress without private network bindings. Name validation cannot guarantee
DNS isolation.

The Worker uses the Cache API for five-minute session grants and best-effort
per-IP throttling at each edge location (10 session opens per minute and
100 exchanges per second across sessions). Each limit uses a fixed time
window. Cache entries contain timestamps and counters, never browsing data.
Active visits renew a grant on the next exchange after half its lifetime.
Idle tabs send no heartbeats. If a grant expires or is evicted, the client
reopens it once only when the Worker rejects the request before forwarding.
An upstream 410 or a network error never triggers a POST retry. Origin
checks and these limits do not provide authentication or a global spending cap.
Uploads are limited to 8 MiB and responses to 12 MiB, with a 25-second
upstream timeout.

`node scripts/stage.mjs` emits the advanced-mode `_worker.js` and its
`_routes.json` alongside the static assets. For local relay tests, run
`npx wrangler pages dev dist` on an isolated network with trusted clients.
The Python static server only previews same-origin content.

## Interactive examples

The module switches illustrate how layout and browser controls affect a
miniature homepage. They do not recompile the engine. The inspector measures
live element bounds. The DevTools, extraction, test and agent examples operate
on a local sample document. They expose `window.rechromDemo` inside the
overview, with `scrape()`, `snapshot()`, `runTests()` and `activate('button', 'Save')`.
The desktop debugger is documented [in the engine repository](https://github.com/rechrom/rechrom/tree/main/crates/browser/devtools).

## Deployment

Production branch: `main`. Deployment directory: `dist/`. Cloudflare Pages project: `rechrom-website`, using Direct Upload, not Cloudflare's Git integration.

1. Create a Cloudflare API token scoped to the intended account with **Account → Cloudflare Pages → Edit**.
2. Add these repository **Actions secrets** at [Settings → Secrets and variables → Actions](https://github.com/rechrom/website/settings/secrets/actions):
   - `CLOUDFLARE_ACCOUNT_ID`
   - `CLOUDFLARE_API_TOKEN`
3. Push to `main` or manually run **Cloudflare Pages** in the Actions tab.

The workflow looks up the current head of `rechrom/rechrom` main at the start
of each run. It uses that revision throughout the build, caches the runtime by
revision and build recipe, then passes the tested artifact to a separate
deployment job. No revision needs to be entered by hand.

A single daily run at 04:17 UTC compares the latest engine
revision with [the one in production](https://rechrom.dev/runtime/engine.txt).
An equal revision skips the build and deploy jobs. Other triggers always run
the checks. GitHub may delay scheduled runs. A failed check leaves the previous
deployment active. A manual run on main refreshes the site on demand.

The first deployment automatically creates `rechrom-website` with production branch `main`. Subsequent deployments reuse it. An existing Git-integrated project or a different production branch is rejected without modifying its configuration.

Pull requests run syntax and local asset checks without deployment credentials. Production deploys only after those checks pass. Action revisions and Wrangler are pinned. The `scripts/stage.mjs` step copies public files to `dist/`, adds versioned script and stylesheet URLs and places the SDK in a content-addressed directory. Only the tested `dist/` artifact is uploaded; local previews, comparison images, repository files and credentials are excluded.

Cloudflare's [Direct Upload CI guide](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/) describes the deployment method and token permissions. Custom domains are configured separately from deployment.

## Custom domains

Intended primary domain: `rechrom.dev`. Redirect domain: `rechrom.com`.

Both domains are attached to the Pages project and have Cloudflare Free DNS zones. Namecheap remains the registrar for `rechrom.dev`; Alibaba Cloud remains the registrar for `rechrom.com`. Both registrars now use `jeff.ns.cloudflare.com` and `natasha.ns.cloudflare.com`, as independently assigned to these two zones. The original Namecheap MX and SPF records were preserved. The original Alibaba Cloud DNS zone had no records.

Each apex has a proxied CNAME to `rechrom-website.pages.dev`. The `rechrom.com` zone has an active rule named **Rechrom canonical domain redirect**, matching the specification in `ops/rechrom-com-redirect.json` in the `http_request_dynamic_redirect` phase. It redirects to `https://rechrom.dev`, preserving the URL path and query string. Existing unrelated rules must be preserved when changing this configuration.

The custom-domain setup is separate from ordinary Actions deployment. Keep the deployment token scoped to Pages; DNS and redirect configuration was completed through the Cloudflare and registrar dashboards. `.cloudflare-domain-token` is gitignored and is not required for routine deployment.

Verification on October 1, 2026: both registrars saved the new nameservers, both Pages custom domains are active, and `https://rechrom.dev/` returns 200 with valid HTTPS. The `.com` HTTPS edge returns 301 with the original path and query string when tested using its current public DNS addresses. Cloudflare DNS resolves both domains; some local resolvers still have the previous `.com` negative DNS response cached. The Pages fallback remains available while those caches update.

## Site links

The GitHub icon in the header links to the [engine repository](https://github.com/rechrom/rechrom). The homepage footer links to the in-browser guide.

## Assets

- Node uses Brotli quality 11 with a 24-bit window. Hosts without native
  Brotli streams use `brotli-dec-wasm` under its MIT license, included in the
  staged runtime. All runtime files are served from the same origin.

- Rechrom logo and layout demonstrations: project assets.
- Inter Tight and Inter: SIL Open Font License; licenses are included in `public/assets/`.
- GitHub icon: Octicons, MIT; included license.
- Chromium logo: unmodified asset from [browser-logos](https://github.com/alrra/browser-logos/tree/main/src/chromium); source recorded in `public/assets/chromium-logo-source.txt`. Chromium is a third-party trademark.
