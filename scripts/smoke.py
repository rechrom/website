"""Check both modes of the homepage and a genuine revisit inside the WebAssembly browser."""
import os
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

import serve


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
        assert seen.count("/") == 4, seen  # direct, plain, host, guest
        assert not any(path.startswith("/start") for path in seen)
        page.wait_for_function("typeof browser !== 'undefined' && !!browser")
        # A new guest navigation must stay at the root with no nested SDK.
        with page.expect_request_finished(lambda r: urlsplit(r.url).path == "/showcase.js"):
            with page.expect_request(lambda r: r.url == origin + "/?visit=again"):
                page.evaluate("browser.navigate(location.origin + '/?visit=again')")
        assert seen.count("/") == 5, seen
        assert not any(path.startswith("/start") for path in seen)
        assert sum(path.endswith("/rechrom.bin") for path in seen) == 1, seen
        assert sum(path.endswith("/rechrom.js") for path in seen) == 1, seen
        assert not errors, errors
        page.evaluate("browser.dispose()")
        chrome.close()
        server.shutdown()
        print("Verified direct entry, plain overview and Rechrom Web re-entry.")


if __name__ == "__main__":
    main()
