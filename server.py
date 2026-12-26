"""infowebcanget.voidall.com: shows visitors what their browser reveals about their device.

  GET  /                -> the page
  GET  /me              -> what only the server can see: address, country, protocol

The Floater tool (https://github.com/jebin2/infowebcanget#floater) also uses one-time addresses:

  POST /new             -> {"code", "secret"}      the tool asks for a code
  GET  /<code>          -> the page                the phone opens it
  POST /<code>          <- the report              the page sends it
  GET  /result/<code>   -> {"opened", "report"}    the tool reads it, with the secret in X-Secret

Reports are kept in memory only, and deleted once read or after five minutes.
Visits to the front page are not kept or logged at all. Needs nothing but Python.
"""
import argparse
import hmac
import json
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

LETTERS = "abcdefghjkmnpqrstuvwxyz"  # easy to type and read, no i, l or o
CODE_LENGTH = 6
KEEP_SECONDS = 300
MAX_SESSIONS = 1000
MAX_PER_VISITOR = 20
MAX_REPORT = 16384

TYPES = {".html": "text/html", ".css": "text/css", ".js": "text/javascript"}
# Read once at the start, so a request can never reach any other file.
STATIC = {"/" + f.name: (TYPES[f.suffix], f.read_bytes())
          for f in (Path(__file__).resolve().parent / "static").iterdir() if f.suffix in TYPES}
PAGE = STATIC.pop("/index.html")


def clean(raw):
    """Only the expected fields, with the expected types. Raises on anything else."""
    numbers = {k: float(raw[k]) for k in ("width", "height", "scale", "pageWidth", "pageHeight", "touchPoints")}
    if not all(0 <= n < 100000 for n in numbers.values()):
        raise ValueError("out of range")
    return numbers | {"details": clean_details(raw["details"])}


def clean_text(value, longest):
    if not isinstance(value, str):
        raise TypeError("not text")
    return "".join(c for c in value[:longest] if c.isprintable())


def clean_details(raw):
    """{group: {label: value}}, all short printable text."""
    if len(raw) > 20 or any(len(rows) > 40 for rows in raw.values()):
        raise ValueError("too many details")
    return {clean_text(title, 60): {clean_text(k, 60): clean_text(v, 400) for k, v in rows.items()}
            for title, rows in raw.items()}


class Sessions:
    """The codes handed out in the last minutes."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._lock = threading.Lock()
        self._live = {}

    def create(self, visitor):
        """A new (code, secret), or None when there are too many."""
        with self._lock:
            self._forget_old()
            mine = sum(s["visitor"] == visitor for s in self._live.values())
            if len(self._live) >= MAX_SESSIONS or mine >= MAX_PER_VISITOR:
                return None
            code = "".join(secrets.choice(LETTERS) for _ in range(CODE_LENGTH))
            if code in self._live:
                return None
            secret = secrets.token_urlsafe(24)
            self._live[code] = {"visitor": visitor, "secret": secret, "made": self._clock(),
                                "opened": False, "report": None}
            return code, secret

    def open(self, code):
        with self._lock:
            session = self._find(code)
            if session:
                session["opened"] = True
            return bool(session)

    def report(self, code, report):
        """Keeps the first report only."""
        with self._lock:
            session = self._find(code)
            if not session or session["report"]:
                return False
            session["report"] = report
            return True

    def result(self, code, secret):
        with self._lock:
            session = self._find(code)
            if not session or not hmac.compare_digest(session["secret"].encode(), secret.encode()):
                return None
            if session["report"]:
                del self._live[code]
            return {"opened": session["opened"], "report": session["report"]}

    def _find(self, code):
        self._forget_old()
        return self._live.get(code)

    def _forget_old(self):
        oldest = self._clock() - KEEP_SECONDS
        for code in [c for c, s in self._live.items() if s["made"] < oldest]:
            del self._live[code]


class Handler(BaseHTTPRequestHandler):
    timeout = 10
    server_version = "infowebcanget"
    sys_version = ""

    def do_GET(self):
        path = self.path.partition("?")[0]
        if path == "/":
            return self.answer(200, *PAGE)
        if path in STATIC:
            return self.answer(200, *STATIC[path])
        if path == "/me":
            return self.answer_json(200, self.visitor_details())
        if path.startswith("/result/"):
            result = self.server.sessions.result(path[len("/result/"):], self.headers.get("X-Secret", ""))
            return self.answer_json(200, result) if result else self.answer_text(404, "not found")
        if self.server.sessions.open(path[1:]):
            return self.answer(200, *PAGE)
        self.answer_text(404, "This address is unknown or has expired.")

    def visitor(self):
        # Behind Cloudflare every visitor comes from the tunnel; this header tells them apart.
        return self.headers.get("CF-Connecting-IP", self.client_address[0])

    def visitor_details(self):
        """Only what the visitor's own request says. Cloudflare adds the country and the data centre."""
        found = {
            "Your address": self.visitor(),
            "Country": self.headers.get("CF-IPCountry", ""),
            "Reached through": self.headers.get("CF-Ray", "").partition("-")[2],
            "Preferred languages": self.headers.get("Accept-Language", ""),
        }
        return {k: v for k, v in found.items() if v and v != "XX"}

    def do_POST(self):
        length = self.headers.get("Content-Length", "")
        if not (length.isascii() and length.isdigit()) or int(length) > MAX_REPORT:
            self.close_connection = True
            return self.answer_text(400, "bad request")
        body = self.rfile.read(int(length))
        if self.path == "/new":
            made = self.server.sessions.create(self.visitor())
            if not made:
                return self.answer_text(429, "too many")
            return self.answer_json(200, dict(zip(("code", "secret"), made)))
        try:
            report = clean(json.loads(body))
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
            return self.answer_text(400, "bad report")
        if self.server.sessions.report(self.path[1:], report):
            return self.answer_text(200, "ok")
        self.answer_text(404, "not found")

    def answer_text(self, status, text):
        self.answer(status, "text/plain", text.encode())

    def answer_json(self, status, value):
        self.answer(status, "application/json", json.dumps(value).encode())

    def answer(self, status, kind, data):
        self.send_response(status)
        self.send_header("Content-Type", kind + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; "
                         "style-src-attr 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; "
                         "frame-ancestors 'none'")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass  # keeps visitors' addresses and codes out of the logs


def make_server(address="127.0.0.1", port=7864):
    server = ThreadingHTTPServer((address, port), Handler)
    server.daemon_threads = True
    server.sessions = Sessions()
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=7864)
    make_server(port=parser.parse_args().port).serve_forever()
