#!/usr/bin/env python3
import os
import sys
import mimetypes
import urllib.request
import urllib.error
from http.server import HTTPServer, SimpleHTTPRequestHandler

mimetypes.add_type('text/html; charset=utf-8', '.html')
mimetypes.add_type('text/css; charset=utf-8', '.css')
mimetypes.add_type('application/javascript; charset=utf-8', '.js')
mimetypes.add_type('application/json; charset=utf-8', '.json')

DIST_DIR = sys.argv[1] if len(sys.argv) > 1 else "."
BACKEND = sys.argv[2] if len(sys.argv) > 2 else "http://192.168.31.218:3000"
PORT = int(sys.argv[3]) if len(sys.argv) > 3 else 8080

PROXY_PREFIXES = ("/api/", "/uploads/", "/plugins/", "/plugins-content")


class Handler(SimpleHTTPRequestHandler):
    def _proxy(self):
        target = BACKEND + self.path
        data = None
        if self.command in ("POST", "PUT", "PATCH", "DELETE"):
            length = int(self.headers.get("Content-Length", 0) or 0)
            data = self.rfile.read(length) if length else None
        headers = {k: v for k, v in self.headers.items() if k.lower() not in ("host", "content-length")}
        req = urllib.request.Request(target, data=data, headers=headers, method=self.command)
        try:
            resp = urllib.request.urlopen(req, timeout=30)
            body = resp.read()
            status = resp.status
            h = resp.headers
        except urllib.error.HTTPError as e:
            body = e.read()
            status = e.code
            h = e.headers
        except Exception as e:  # noqa
            self.send_error(502, "Bad gateway: %s" % e)
            return
        self.send_response(status)
        for k in ("Content-Type", "Content-Length", "Set-Cookie", "Location"):
            if k in h:
                self.send_header(k, h[k])
        self.end_headers()
        self.wfile.write(body)

    def do_proxy(self):
        self._proxy()

    def do_GET(self):
        if self.path.startswith(PROXY_PREFIXES):
            return self._proxy()
        # SPA fallback
        f = os.path.join(DIST_DIR, self.path.lstrip("/"))
        if self.path == "/" or (os.path.isdir(f) and not os.path.exists(os.path.join(f, "index.html"))):
            pass
        if self.path != "/" and os.path.isfile(f):
            return SimpleHTTPRequestHandler.do_GET(self)
        # fallback to index.html
        self.path = "/index.html"
        return SimpleHTTPRequestHandler.do_GET(self)

    def do_POST(self):
        if self.path.startswith(PROXY_PREFIXES):
            return self._proxy()
        self.send_error(405)

    def do_PUT(self):
        if self.path.startswith(PROXY_PREFIXES):
            return self._proxy()
        self.send_error(405)

    def do_DELETE(self):
        if self.path.startswith(PROXY_PREFIXES):
            return self._proxy()
        self.send_error(405)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    os.chdir(DIST_DIR)
    httpd = HTTPServer(("0.0.0.0", PORT), Handler)
    print("Serving %s on http://0.0.0.0:%d  (proxy -> %s)" % (DIST_DIR, PORT, BACKEND))
    httpd.serve_forever()
