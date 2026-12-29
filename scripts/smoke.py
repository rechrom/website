"""Check both routes and a genuine revisit inside the WebAssembly browser."""
import os
import threading
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from serve import Handler


def main():
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, sync_playwright() as pw:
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
        direct.wait_for_url(origin + "/start/?from=app#top")
        assert "already" in direct.locator("#headline").inner_text()
        direct.close()

        plain = chrome.new_page()
        observe(plain)
        plain.goto(origin + "/start/#live")
        assert "Meet" in plain.locator("#headline").inner_text()
        assert not any(path.startswith("/runtime/") for path in seen), seen
        plain.close()

        page = chrome.new_page(viewport={"width": 1200, "height": 800})
        observe(page)
        with page.expect_request_finished(lambda r: r.url == origin + "/start/showcase.js"):
            page.goto(origin + "/")
            page.wait_for_selector("body.ready")
        page.wait_for_function("typeof browser !== 'undefined' && !!browser")
        # The real guest loads the homepage again inside its own tab.
        # Check both the redirect and the absence of another SDK download.
        with page.expect_request(lambda r: r.url == origin + "/start/?visit=again"):
            page.evaluate("browser.navigate(location.origin + '/?visit=again')")
        assert seen.count("/runtime/rechrom.bin") == 1, seen
        assert seen.count("/runtime/rechrom.js") == 1, seen
        assert not errors, errors
        page.evaluate("browser.dispose()")
        chrome.close()
        server.shutdown()
        print("Verified direct entry, plain overview and Rechrom Web re-entry.")


if __name__ == "__main__":
    main()
