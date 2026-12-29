"""Check both modes of the homepage and a genuine revisit inside the WebAssembly browser."""
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

import serve


def check_favorite(page):
    """Click the real shortcut in Rechrom, with the destination intercepted locally."""
    page.context.route("https://www.google.com/**", lambda route: route.fulfill(
        content_type="text/html", body="<!doctype html><title>Favorite opened</title>"))
    page.evaluate("browser.navigate('about:home')")
    # The new-tab page paints after the toolbar. Find the red part of the
    # Google mark in the center column before clicking the WebAssembly canvas.
    point = page.wait_for_function("""() => {
      const canvas = document.querySelector('.ready').shadowRoot.querySelector('canvas');
      const left = Math.floor(canvas.width / 2) - 16;
      const top = Math.floor(canvas.height / 2);
      const pixels = canvas.getContext('2d').getImageData(left, top, 32, 240).data;
      for (let p = 0; p < pixels.length; p += 4) {
        if (pixels[p] > 240 && pixels[p+1] < 90 && pixels[p+2] < 30) {
          return {x: canvas.width / 2, y: top + Math.floor(p / 128)};
        }
      }
    }""", polling=150).json_value()
    with page.context.expect_page() as opened:
        page.locator("canvas").click(position=point)
    tab = opened.value
    tab.wait_for_url("https://www.google.com/")
    assert tab.title() == "Favorite opened"
    assert tab.evaluate("!window.opener && !document.referrer")
    assert page.locator("#outside").is_hidden()
    tab.close()


def check_external_pages(page):
    """Use a second origin so the host browser enforces real CORS rules."""
    calls = []

    class OtherSite(BaseHTTPRequestHandler):
        def do_GET(self):
            calls.append((self.path, self.headers.get("Cookie"), self.headers.get("Referer")))
            self.send_response(200)
            if self.path != "/blocked":
                self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            if self.path == "/public":
                self.wfile.write(b'<!doctype html><script>location.replace("/blocked")</script>')
            else:
                self.wfile.write(b"<!doctype html><h1>External page</h1>")

    with ThreadingHTTPServer(("127.0.0.1", 0), OtherSite) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        site = f"http://127.0.0.1:{server.server_port}"
        page.context.add_cookies([{"url": site, "name": "host_only", "value": "test"}])
        # Only the script executed inside the other site's document can
        # initiate the second navigation. Its destination denies CORS.
        page.evaluate("url => browser.navigate(url)", site + "/public")
        link = page.locator("#outside a")
        link.wait_for()
        assert link.get_attribute("href") == site + "/blocked"
        assert link.get_attribute("rel") == "noopener noreferrer"
        assert {"/public", "/blocked"}.issubset({path for path, _, _ in calls}), calls
        assert all(cookie is None and ref is None for _, cookie, ref in calls), calls
        page.locator("#outside button").click()
        assert link.is_hidden()
        server.shutdown()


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

        page = chrome.new_page(viewport={"width": 1200, "height": 800})
        observe(page)
        page.goto(origin + "/")
        page.wait_for_selector(".ready")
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
        check_external_pages(page)
        check_favorite(page)
        assert sum(path.endswith("/rechrom.bin") for path in seen) == 1, seen
        assert sum(path.endswith("/rechrom.js") for path in seen) == 1, seen
        assert not errors, errors
        page.evaluate("browser.dispose()")
        chrome.close()
        server.shutdown()
        print("Verified the homepage, re-entry, anonymous cross-origin navigation and fallback.")


if __name__ == "__main__":
    main()
