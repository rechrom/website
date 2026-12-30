"""Check both modes of the homepage and a genuine revisit inside the WebAssembly browser."""
import base64
import hashlib
import json
import os
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

import serve


def check_interrupted_download(chrome):
    """One request per load, even when the server marks bad data immutable."""
    binary, = (serve.PUBLIC / "runtime").glob("*/rechrom.bin")
    data = binary.read_bytes()
    half = len(data) // 2
    attempts = []

    class Interrupted(serve.Handler):
        def do_GET(self):
            if not urlsplit(self.path).path.endswith("/rechrom.bin"):
                return super().do_GET()
            attempts.append(self.headers.get("Range"))
            if len(attempts) == 1:
                payload = data[:half]
            elif len(attempts) == 2:
                payload = bytes([data[0] ^ 1]) + data[1:]
            else:
                payload = b""
            self.send_response(200 if payload else 503)
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    with ThreadingHTTPServer(("127.0.0.1", 0), Interrupted) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        page = chrome.new_page(locale="en-US", viewport={"width": 375, "height": 667})
        page.add_init_script("navigator.clipboard.writeText = async text => {window.copied = text}")
        page.goto(f"http://127.0.0.1:{server.server_port}/")
        page.locator("#retry").wait_for()
        assert page.locator("[data-runtime]").get_attribute("data-sha256") == hashlib.sha256(data).hexdigest()
        detail = page.locator("#reason").inner_text()
        assert "Incomplete rechrom.bin" in detail and f"{half:,} / {len(data):,}" in detail
        page.locator("#copy-error").click()
        assert detail in page.evaluate("window.copied")
        empty = "async () => !(await (await caches.open('rechrom-engine')).keys()).length"
        assert attempts == [None] and page.evaluate(empty)
        # A damaged entry from a previous visit must also be discarded.
        page.evaluate("""async () => (await caches.open('rechrom-engine'))
            .put('/runtime/rechrom.bin', new Response('broken'))""")
        for expected in ("SHA-256 mismatch", "HTTP 503"):
            with page.expect_navigation():
                page.locator("#retry").click()
            page.locator("#retry").wait_for()
            assert expected in page.locator("#reason").inner_text()
            assert page.evaluate(empty)
        assert attempts == [None] * 3
        page.close()
        server.shutdown()


def check_slow_start(chrome, origin):
    """The deadline measures inactivity, and a user can leave a slow download."""
    page = chrome.new_page(locale="en-US")
    page.clock.install()
    page.add_init_script("""{
        const original = window.fetch;
        window.fetch = (url, options) => {
            if (!String(url).endsWith('rechrom.bin')) return original(url, options);
            window.download = options.signal;
            return Promise.resolve(new Response(new ReadableStream({
                start(stream) { window.chunk = () => stream.enqueue(new Uint8Array(32)); }
            })));
        };
    }""")
    page.goto(origin + "/")
    page.wait_for_function("!!window.chunk")
    assert page.evaluate("getComputedStyle(document.documentElement).overscrollBehaviorY") == "none"
    page.clock.fast_forward(100_000)
    assert page.locator("#overview").is_visible()
    page.evaluate("chunk()")
    page.wait_for_function("document.querySelector('body > div').shadowRoot.querySelector('#bytes').textContent")
    page.clock.fast_forward(30_000)
    assert page.locator("#retry").is_hidden()
    page.locator("#overview").click()
    assert page.evaluate("download.aborted")
    assert page.evaluate("getComputedStyle(document.documentElement).overscrollBehaviorY") == "auto"
    assert "Meet" in page.locator("#headline").inner_text()
    page.close()


def check_decoder_cleanup(chrome, origin, *, cancel):
    """Release the fallback Worker on both errors and user cancellation."""
    page = chrome.new_page(locale="en-US")
    if cancel:
        page.clock.install()
    page.add_init_script("window.DecompressionStream = undefined")
    # Leave the Worker waiting for the user to opt out, or fail immediately.
    handler = "{}" if cancel else "postMessage({error: 'test decode failure'})"
    page.route("**/brotli-worker.js", lambda route: route.fulfill(
        headers={"Cross-Origin-Embedder-Policy": "require-corp"},
        content_type="text/javascript", body="self.onmessage = () => " + handler))
    # Worker.expect_event was added after the Playwright release pinned in CI.
    page.expose_function("decoderStopped", lambda: not page.workers)
    with page.expect_worker(lambda w: w.url.endswith("/brotli-worker.js")):
        page.goto(origin + "/")
    if cancel:
        page.clock.fast_forward(16_000)
        page.locator("#overview").click()
        assert "Meet" in page.locator("#headline").inner_text()
    else:
        page.locator("#retry").wait_for()
        detail = page.locator("#reason").inner_text()
        assert "test decode failure" in detail, detail
    page.wait_for_function("() => decoderStopped()")
    page.close()


def check_external_pages(page):
    """Exercise the shipped guest's cookie jar, form submission and cross-site redirect."""
    seen = []
    page.context.add_cookies([{"url": page.url, "name": "outer", "value": "host-only"}])

    def proxy(route):
        req = route.request
        path = urlsplit(req.url).path
        assert not req.header_value("Cookie")
        if path == "/proxy/session":
            if req.method == "DELETE":
                route.fulfill(status=204)
            else:
                route.fulfill(json={"token": "local-browser-test", "ttlMs": 300000}, status=201)
            return
        assert req.header_value("X-Rechrom-Session") == "local-browser-test"
        task = json.loads(base64.b64decode(req.header_value("X-Rechrom-Exchange")))
        fields = dict((name.lower(), value) for name, value in task["headers"])
        assert task["method"] == ("POST" if task["url"] == "https://example.org/send" else "GET")
        if urlsplit(task["url"]).hostname == "example.net":
            assert "cookie" not in fields
        seen.append(task["url"])
        body = ""
        status = 200
        headers = [["content-type", "text/html; charset=utf-8"]]
        if task["url"] == "https://example.org/first":
            status = 302
            headers.extend([["location", "/form"], ["set-cookie", "first=1; Path=/; Secure; HttpOnly"],
                            ["set-cookie", "second=2; Path=/; Secure"]])
        elif task["url"] == "https://example.org/form":
            assert set(fields["cookie"].split("; ")) == {"first=1", "second=2"}
            body = ('<!doctype html><form method="post" action="/send"><input name="q" value="Rust Web"></form>'
                    '<script>document.querySelector("form").submit()</script>')
        elif task["url"] == "https://example.org/send":
            assert set(fields["cookie"].split("; ")) == {"first=1", "second=2"}
            assert fields["referer"] == "https://example.org/form"
            assert fields["content-type"].startswith("application/x-www-form-urlencoded")
            assert req.post_data_buffer == b"q=Rust+Web"
            status = 303
            headers.append(["location", "https://example.net/landing"])
        elif task["url"] == "https://example.net/landing":
            # Client-rendered pages often style an SVG icon before mounting
            # any content. Test the shipped guest, not the host browser's DOM.
            body = """<!doctype html><body><script>
              const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
              const video = document.createElement("video");
              let result = "/missing-svg-style";
              try {
                icon.style.width = "24px";
                icon.style.height = "16px";
                document.body.appendChild(icon);
                if (icon.style.width === "24px" && icon.style.height === "16px") {
                  result = "/missing-media-probe";
                  if (video.canPlayType('video/webm; codecs="vp9"')) {
                    result = "/missing-defaults";
                    if (Intl.DateTimeFormat && document.fonts && FontFace && DOMMatrix &&
                        document.body.animate && crypto.getRandomValues && !crypto.subtle &&
                        typeof Worker === "undefined" && typeof WebAssembly === "undefined" &&
                        typeof indexedDB === "undefined" && typeof AudioContext === "undefined" &&
                        typeof WebGLRenderingContext === "undefined" && !navigator.gpu &&
                        typeof video.play === "function" && video.canPlayType("audio/mpeg"))
                      result = "/confirmed";
                  }
                }
              } finally {
                location.replace(result);
              }
            </script>"""
        elif task["url"] in {"https://example.net/confirmed", "https://example.net/missing-svg-style",
                             "https://example.net/missing-media-probe", "https://example.net/missing-defaults"}:
            route.fulfill(status=503)
            return
        else:
            status = 404
        meta = json.dumps({"status": status, "headers": headers}).encode()
        route.fulfill(headers={"X-Rechrom-Exchange": base64.b64encode(meta).decode()}, body=body)

    page.route("**/proxy/*", proxy)
    page.evaluate("browser.navigate('https://example.org/first')")
    page.locator("#outside").wait_for()
    assert "example.net" in page.locator("#outside").inner_text()
    assert "https://example.net/missing-svg-style" not in seen, "Guest SVG elements need writable inline styles"
    assert "https://example.net/missing-media-probe" not in seen, "Expected WebCodecs VP9 support in Chrome"
    assert "https://example.net/missing-defaults" not in seen, "Expected the default Web API preset"
    assert [s for s in seen if not s.endswith("favicon.ico")] == [
        "https://example.org/first", "https://example.org/form", "https://example.org/send",
        "https://example.net/landing", "https://example.net/confirmed"]
    assert [c["name"] for c in page.context.cookies()] == ["outer"]
    assert len(page.context.pages) == 1
    page.locator("#outside button").click()


def main():
    if "SITE_DIR" in os.environ:
        serve.PUBLIC = Path(os.environ["SITE_DIR"]).resolve()
    with ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        chrome = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        seen = []
        errors = []

        def observe(page):
            page.set_default_timeout(90000)
            page.on("request", lambda request: seen.append(urlsplit(request.url).path))
            page.on("pageerror", lambda error: errors.append(str(error)))

        direct = chrome.new_page(user_agent="Mozilla/5.0 Rechrom/154.0.0.0")
        observe(direct)
        direct.goto(origin + "/?from=app#top", wait_until="commit")
        direct.wait_for_load_state("load")
        assert direct.url == origin + "/?from=app#top"
        assert "already" in direct.locator("#headline").inner_text()
        direct.close()

        plain = chrome.new_page()
        observe(plain)
        plain.add_init_script("Object.defineProperty(window, 'crossOriginIsolated', {value:false})")
        plain.goto(origin + "/#live")
        assert "Meet" in plain.locator("#headline").inner_text()
        assert not any(path.startswith("/runtime/") for path in seen), seen
        plain.close()

        check_slow_start(chrome, origin)
        check_decoder_cleanup(chrome, origin, cancel=False)
        check_decoder_cleanup(chrome, origin, cancel=True)
        if "SITE_DIR" in os.environ:
            check_interrupted_download(chrome)
        # Exercise startup at tablet pixel density, including the first
        # large software surfaces shared by the WebAssembly workers.
        page = chrome.new_page(viewport={"width": 1024, "height": 1366}, device_scale_factor=2)
        # Exercise the fallback even on hosts with native Brotli support.
        page.add_init_script("window.DecompressionStream = undefined")
        observe(page)
        page.goto(origin + "/")
        page.wait_for_selector(".ready, #retry:visible")
        assert page.locator(".ready").is_visible(), page.locator("#reason").inner_text()
        assert any(path.endswith("/brotli-worker.js") for path in seen)
        assert not any(w.url.endswith("/brotli-worker.js") for w in page.workers)
        if "SITE_DIR" in os.environ:
            assert "/styles.css" not in seen, "The download screen must be styled before first paint"
        assert seen.count("/") == 4, seen  # direct, plain, host, guest
        assert not any(path.startswith("/start") for path in seen)
        page.wait_for_function("typeof browser !== 'undefined' && !!browser")
        # A new guest navigation must stay at the root with no nested SDK.
        with page.expect_request_finished(lambda r: urlsplit(r.url).path == "/showcase.js"):
            with page.expect_request(lambda r: r.url == origin + "/?visit=again"):
                page.evaluate("browser.navigate(location.origin + '/?visit=again')")
        assert seen.count("/") == 5, seen
        assert not any(path.startswith("/start") for path in seen)
        assert not any(path.startswith("/proxy/") for path in seen)
        check_external_pages(page)
        assert sum(path.endswith("/rechrom.bin") for path in seen) == 1, seen
        assert sum(path.endswith("/rechrom.js") for path in seen) == 1, seen
        memory = page.locator("#memory")
        memory.wait_for()
        page.wait_for_function("""() => document.querySelector('.ready').shadowRoot
            .querySelector('#memory').style.getPropertyValue('--level') !== ''""")
        assert memory.inner_text().endswith(" MB")
        assert page.locator("canvas").first.evaluate("c => getComputedStyle(c).touchAction") == "none"
        assert not any("/memory/" in path for path in seen), seen
        with page.expect_request(lambda r: r.url.endswith("/memory/client.html")):
            memory.click()
        page.evaluate("browser.openMemory()")
        assert memory.get_attribute("aria-expanded") == "true"
        memory.click()
        assert not page.evaluate("browser.memoryPanelOpen")
        assert not any("/devtools/" in path for path in seen), seen
        assert not errors, errors
        with page.expect_response(lambda r: r.url.endswith("/proxy/session") and r.request.method == "DELETE"):
            page.evaluate("browser.dispose()")
        if "SITE_DIR" in os.environ:
            # A second launch can use the verified binary without another GET.
            page.set_viewport_size({"width": 375, "height": 800})
            page.reload()
            page.wait_for_selector(".ready, #retry:visible")
            assert page.locator(".ready").is_visible(), page.locator("#reason").inner_text()
            assert sum(path.endswith("/rechrom.bin") for path in seen) == 1, seen
            # No canvas click should be needed for F12 on a fresh narrow page.
            toggle = page.locator("#devtools")
            toggle.wait_for()
            toggle.evaluate("""button => {
                window.toolsBusy = [];
                new MutationObserver(() => toolsBusy.push(button.disabled))
                    .observe(button, {attributes: true, attributeFilter: ['disabled']});
            }""")
            assert not any("/devtools/" in path for path in seen), seen
            with page.expect_request(lambda r: r.url.endswith("/devtools/backend.wasm")):
                page.keyboard.press("F12")
            page.evaluate("browser.installDevTools()")
            page.wait_for_function("toolsBusy.includes(true) && toolsBusy.at(-1) === false")
            assert toggle.inner_text() == "DevTools"
            for asset in ("backend.wasm", "client.html"):
                assert sum(path.endswith("/devtools/" + asset) for path in seen) == 1, seen
            assert not errors, errors
            page.evaluate("browser.dispose()")
        chrome.close()
        server.shutdown()
        print("Verified the homepage, re-entry, on-demand relay, guest cookies, POST and redirects.")


if __name__ == "__main__":
    main()
