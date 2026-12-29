"""Local static preview with the same isolation headers as Cloudflare Pages."""

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from argparse import ArgumentParser

PUBLIC = Path(__file__).resolve().parents[1] / "public"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def do_GET(self):
        if urlsplit(self.path).path in {"/start", "/start/"}:
            self.send_response(301)
            self.send_header("Location", "/")
            self.end_headers()
            return
        super().do_GET()

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        super().end_headers()


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--port", default=4317, type=int)
    parser.add_argument("--bind", default="127.0.0.1")
    args = parser.parse_args()
    with ThreadingHTTPServer((args.bind, args.port), Handler) as server:
        print(f"Rechrom preview at http://{args.bind}:{args.port}/", flush=True)
        server.serve_forever()
