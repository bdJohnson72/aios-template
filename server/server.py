#!/usr/bin/env python3
"""The AIOS server: one read-only page on http://127.0.0.1:<port>/aios/ and the JSON it polls. Start it with `python3 aios.py`.

  GET  /                          redirects to /aios/
  GET  /aios/                     the shell (aios/index.html): a full-screen tab bar for a second monitor
  GET  /api/aios                  every tile's data with a read time per tile (aios_sources.aggregate); a source that fails is that tile's
                                  "not checked" with the error, never a failed call
  GET  /aios/orca-shim.js         the stand-in for Orca's `orca` object that lets the Orbit and Vault Graph panels run in a browser
  GET  /aios/panel/<plugin>/...   a plugin's panel/ folder (orbit-panel, vault-graph), read in place (aios_panels.py)
  GET  /api/panel/<plugin>/<req>  one plugin.request from the shim (?input=<json>), read-only

Every route only reads. Only this Mac: the server binds 127.0.0.1, and every request must carry Host 127.0.0.1:<port> or
localhost:<port>, so a DNS-rebinding page cannot reach it.
"""
import datetime, json, os, re, sys
from urllib.parse import parse_qs, unquote, urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)   # `python3 -I` does not put the script's own folder on the path
import config  # noqa: E402
import aios_sources  # noqa: E402
import aios_panels  # noqa: E402

AIOS_CSP = ("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; "
            "frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")   # one self-contained page: no CDN, no font,
# no other origin; it frames only this server's own /aios/panel/ pages (the Orbit and Vault tabs)
PANEL_URL = re.compile(r"^/aios/panel/([a-z0-9-]+)(/.*)?$")
PANEL_API = re.compile(r"^/api/panel/([a-z0-9-]+)/([A-Za-z0-9_.]+)$")


def now_iso():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


class Handler(BaseHTTPRequestHandler):
    server_version = "aios/1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (now_iso(), fmt % args))

    def send(self, code, body, ctype="application/json; charset=utf-8", headers=None):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        h = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY"}
        h.update(headers or {})
        for k, v in h.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def host_ok(self):
        port = self.server.server_address[1]
        return self.headers.get("Host", "") in ("127.0.0.1:%d" % port, "localhost:%d" % port)

    def do_GET(self):
        if not self.host_ok():
            return self.send(421, {"error": "wrong Host header; open http://127.0.0.1:%d/aios/" % self.server.server_address[1]})
        try:
            self.get()
        except Exception as e:  # noqa: BLE001
            self.send(500, {"error": "%s: %s" % (type(e).__name__, e)})

    def do_POST(self):
        self.send(405, {"error": "the AIOS only reads"})

    def get(self):
        path = urlsplit(self.path).path
        if path in ("/", "/aios"):
            return self.send(301, {"moved": "/aios/"}, headers={"Location": "/aios/"})
        if path in ("/aios/", "/aios/index.html"):
            with open(os.path.join(HERE, "aios", "index.html"), "rb") as f:
                return self.send(200, f.read(), "text/html; charset=utf-8", {"Content-Security-Policy": AIOS_CSP})
        if path == "/aios/orca-shim.js":
            with open(os.path.join(HERE, "aios", "orca-shim.js"), "rb") as f:
                return self.send(200, f.read(), "text/javascript; charset=utf-8", {"Content-Security-Policy": aios_panels.CSP})
        m = PANEL_URL.match(path)
        if m:   # a plugin's panel/ folder, read in place (aios_panels.resolve refuses anything outside it)
            if not m.group(2):
                return self.send(301, {"moved": path + "/"}, headers={"Location": path + "/"})
            try:
                data, ctype = aios_panels.read_file(m.group(1), unquote(m.group(2)[1:]))
            except aios_panels.Refused as e:
                return self.send(e.code, {"error": str(e)})
            return self.send(200, data, ctype, {"Content-Security-Policy": aios_panels.CSP, "X-Frame-Options": "SAMEORIGIN"})
        m = PANEL_API.match(path)
        if m:   # one plugin.request from aios/orca-shim.js; read-only
            try:
                inp = aios_panels.parse_input((parse_qs(urlsplit(self.path).query).get("input") or [None])[0])
                return self.send(200, aios_panels.request(m.group(1), m.group(2), inp))
            except aios_panels.Refused as e:
                return self.send(e.code, {"error": str(e)})
        if path == "/api/aios":
            return self.send(200, aios_sources.aggregate())
        return self.send(404, {"error": "not found"})


def make_server(port=None):
    return ThreadingHTTPServer(("127.0.0.1", config.PORT if port is None else port), Handler)


def main():
    srv = make_server()
    aios_sources.warm()   # the cached sources (orca bot items, launchctl) start on their own threads
    aios_panels.warm()    # the Vault tab's graph, off the request thread
    sys.stderr.write("%s AIOS (%s) on http://127.0.0.1:%d/aios/\n" % (now_iso(), config.mode(), srv.server_address[1]))
    srv.serve_forever()


if __name__ == "__main__":
    main()
