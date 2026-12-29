# Rechrom website

The root URL serves both views. Ordinary browsers start Rechrom Web in a canvas.
The first tab visits the same URL. Rechrom renders the product overview
directly, with no second engine download. The page recognizes a
`Rechrom/<version>` token or a matching User-Agent Client Hint brand in
the guest navigator. A URL fragment cannot enable the "already using" message.

Browsers without the required WebAssembly and isolation features see "Meet Rechrom." The same page works with JavaScript disabled.
UA detection controls presentation only. A custom SDK `userAgent` replaces
the default identity, so a custom browser may opt out of the Rechrom wording.

Live site: https://rechrom.dev/

Cloudflare Pages fallback: https://rechrom-website.pages.dev/

Production is hosted on Cloudflare Pages. The GitHub Actions workflow requires the two deployment secrets described below.

## Development

Use Node.js 22+, Python 3 and rustup. Clone the [engine](https://github.com/rechrom/rechrom)
beside this checkout. The build script uses the engine's pinned Rust toolchain
and Binaryen 130 to produce a QuickJS Web build with host image decoding.
It packages the SDK files and Brotli-compressed WebAssembly module together
in `public/runtime/`. These generated files are ignored by Git.

```sh
npm ci --ignore-scripts
git clone --depth=1 https://github.com/rechrom/rechrom.git ../rechrom
npm run build:web -- ../rechrom
npm run check
npm run dev
```

If you have already built the matching SDK, use `npm run pack:web -- ../rechrom/target/web`.
The local server at http://localhost:4317 sends the isolation headers in
`public/_headers`. To work on the overview alone, use a Rechrom browser or a regular static server without the isolation headers.

Run `CHROMIUM=/path/to/chromium python3 scripts/smoke.py` with Python Playwright
installed. It checks both homepage modes, revisits the homepage in the actual
WebAssembly browser and opens a separate test origin. It also clicks the
Google favorite with its destination intercepted locally, without contacting Google.

## Visiting other sites

The homepage passes an anonymous, read-only transport to `createBrowser`.
It sends GET and HEAD requests directly from the visitor's browser without
a site allowlist or a server-side proxy. The host browser enforces CORS
and mixed-content policy. No host cookies, authorization headers or referrer
are forwarded. Redirects cannot be followed transparently because doing so
could assign a response to the wrong guest origin.

Clicking an external favorite on Rechrom's built-in new tab opens it in an
ordinary browser tab. This requires both a recent user gesture on the canvas
and a user-activated document request from the engine. The destination
receives no opener or referrer. Ordinary tabs use the visitor's normal
browser profile, separate from Rechrom Web.

When a popup is blocked or a document cannot be read directly, a dialog
offers a link to open the destination. Failed subresource requests do not
trigger this prompt. The SDK's default transport is unchanged.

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

The host links to the [engine](https://github.com/rechrom/rechrom) and [build guide](https://github.com/rechrom/rechrom/blob/main/docs/running.md). The in-browser guide is served from the same origin as the homepage.

## Assets

- Node uses Brotli quality 11 with a 24-bit window. Hosts without native
  Brotli streams use `brotli-dec-wasm` under its MIT license, included in the
  staged runtime. All runtime files are served from the same origin.

- Rechrom logo and layout demonstrations: project assets.
- Inter Tight and Inter: SIL Open Font License; licenses are included in `public/assets/`.
- GitHub icon: Octicons, MIT; included license.
- Chromium logo: unmodified asset from [browser-logos](https://github.com/alrra/browser-logos/tree/main/src/chromium); source recorded in `public/assets/chromium-logo-source.txt`. Chromium is a third-party trademark.
