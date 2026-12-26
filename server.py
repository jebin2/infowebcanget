"""infowebcanget.voidall.com: shows visitors what their browser reveals about their device.

  GET  /                -> the page (with server-rendered <noscript> telemetry)
  GET  /me              -> what only the server can see: address, country, headers, protocol
  GET  /myinfo          -> the same as readable lines, for curl
  GET  /ping            -> 204 No Content for lightweight latency/jitter measurement

The Floater tool (https://github.com/jebin2/infowebcanget#floater) also uses one-time addresses:

  POST /new             -> {"code", "secret"}      the tool asks for a code
  GET  /<code>          -> the page                the phone opens it
  POST /<code>          <- the report              the page sends it
  GET  /result/<code>   -> {"opened", "report"}    the tool reads it, with the secret in X-Secret

Reports are kept in memory only, and deleted once read or after five minutes.
Visits to the front page are not kept or logged at all. Needs nothing but Python.
"""
import argparse
import gzip
import hashlib
import hmac
import html
import ipaddress
import json
import math
import secrets
import socket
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

TYPES = {".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml"}
ACCEPT_CH = (
    "Sec-CH-UA, Sec-CH-UA-Mobile, Sec-CH-UA-Platform, Sec-CH-UA-Platform-Version, "
    "Sec-CH-UA-Model, Sec-CH-UA-Arch, Sec-CH-UA-Bitness, Sec-CH-UA-Full-Version-List, "
    "Sec-CH-UA-Form-Factors, Sec-CH-UA-WoW64, Sec-CH-Prefers-Color-Scheme, "
    "Sec-CH-Prefers-Reduced-Motion, Sec-CH-Prefers-Reduced-Transparency, "
    "Sec-CH-DPR, Sec-CH-Viewport-Width, Device-Memory, Save-Data, Downlink, ECT, RTT"
)
CLIENT_HINT_HEADERS = (
    ("Sec-CH-UA", "UA"),
    ("Sec-CH-UA-Full-Version-List", "Full versions"),
    ("Sec-CH-UA-Platform", "Platform"),
    ("Sec-CH-UA-Platform-Version", "Platform version"),
    ("Sec-CH-UA-Mobile", "Mobile"),
    ("Sec-CH-UA-Model", "Model"),
    ("Sec-CH-UA-Arch", "Arch"),
    ("Sec-CH-UA-Bitness", "Bitness"),
    ("Sec-CH-UA-WoW64", "WoW64"),
    ("Sec-CH-UA-Form-Factors", "Form factors"),
    ("Sec-CH-Prefers-Color-Scheme", "Theme"),
    ("Sec-CH-Prefers-Reduced-Motion", "Reduced motion"),
    ("Sec-CH-DPR", "DPR"),
    ("Device-Memory", "Memory"),
    ("Save-Data", "Save-Data"),
    ("ECT", "ECT"),
    ("RTT", "RTT"),
    ("Downlink", "Downlink"),
)
CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self'; "
    "style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; "
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)
NOSCRIPT_MARKER = b"<!--NOSCRIPT-->"


def _pack_asset(kind, data):
    gz = gzip.compress(data, compresslevel=9)
    etag = '"' + hashlib.sha256(data).hexdigest()[:16] + '"'
    return (kind, data, gz if len(gz) < len(data) else None, etag)


def load_static(folder):
    """{path: asset}, read and compressed once at startup, so requests never touch the disk.

    Files refer to each other as "/name.js". Each such address gets ?v=<version>, which changes when
    any file does. Caches may then keep files for long without mixing old and new ones after a deploy.
    """
    files = {"/" + f.name: (TYPES[f.suffix], f.read_bytes()) for f in sorted(folder.iterdir()) if f.suffix in TYPES}
    version = hashlib.sha256(b"".join(data for _, data in files.values())).hexdigest()[:10]
    assets = {}
    for path, (kind, data) in files.items():
        for other in files:
            data = data.replace(f'"{other}"'.encode(), f'"{other}?v={version}"'.encode())
        assets[path] = _pack_asset(kind, data)
    return assets


STATIC = load_static(Path(__file__).resolve().parent / "static")
PAGE = STATIC.pop("/index.html")
PAGE_PARTS = PAGE[1].partition(NOSCRIPT_MARKER)


def clean(raw):
    """Only the expected fields, with the expected types. Raises on anything else."""
    numbers = {k: float(raw[k]) for k in ("width", "height", "scale", "pageWidth", "pageHeight", "touchPoints")}
    if not all(math.isfinite(n) and 0 <= n < 100000 for n in numbers.values()):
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


def describe_ip(addr):
    try:
        parsed = ipaddress.ip_address(addr.split("%", 1)[0])
    except ValueError:
        return ""
    ver = f"IPv{parsed.version}"
    if parsed.is_loopback:
        return f"{ver} (loopback)"
    if parsed.is_private:
        return f"{ver} (private)"
    return f"{ver} (public)"


def parse_protocol(headers, request_version):
    scheme = ""
    cf_visitor = headers.get("CF-Visitor", "")
    if cf_visitor:
        try:
            scheme = str(json.loads(cf_visitor).get("scheme", "")).upper()
        except (ValueError, TypeError, AttributeError):
            scheme = ""
    if not scheme:
        scheme = headers.get("X-Forwarded-Proto", "").split(",")[0].strip().upper()
    http_ver = clean_text(headers.get("CF-HTTP-Version", ""), 20) or request_version
    if scheme and http_ver:
        return f"{scheme} ({http_ver})"
    return scheme or http_ver


def render_noscript_block(details, user_agent):
    """HTML-escaped server-side fallback showing what is leaked even with JS disabled."""
    rows = dict(details)
    if user_agent:
        rows["User-Agent (HTTP)"] = clean_text(user_agent, 300)
    items = "".join(
        f"<div><dt>{html.escape(k)}</dt><dd>{html.escape(v)}</dd></div>"
        for k, v in rows.items()
    )
    return (
        "<noscript><section class=\"noscript-card\">"
        "<h2>Visible even with JavaScript disabled<span>server-side</span></h2>"
        f"<dl>{items}</dl></section></noscript>"
    ).encode("utf-8")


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
            code = None
            for _ in range(8):
                candidate = "".join(secrets.choice(LETTERS) for _ in range(CODE_LENGTH))
                if candidate not in self._live:
                    code = candidate
                    break
            if not code:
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
    protocol_version = "HTTP/1.1"
    timeout = 10
    server_version = "infowebcanget"
    sys_version = ""

    def setup(self):
        super().setup()
        try:
            self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass

    def do_HEAD(self):
        self._handle_get(head_only=True)

    def do_GET(self):
        self._handle_get(head_only=False)

    def _handle_get(self, head_only=False):
        path = self.path.partition("?")[0]
        if path == "/":
            return self.answer_page(head_only=head_only)
        if path in STATIC:
            return self.answer_asset(STATIC[path], cache="public, max-age=86400", head_only=head_only)
        if path == "/ping":
            return self.answer(204, "text/plain", b"", extra_headers={"X-Server-Time": str(int(time.time() * 1000))}, head_only=True)
        if path == "/me":
            extra = {"X-Server-Time": str(int(time.time() * 1000)), "Accept-CH": ACCEPT_CH}
            ua = self.headers.get("User-Agent", "")
            if ua:
                extra["X-UA-Hash"] = hashlib.sha256(ua.encode("utf-8", "replace")).hexdigest()[:16]
            return self.answer_json(200, self.visitor_details(), extra_headers=extra, head_only=head_only)
        if path == "/myinfo":
            return self.answer_text(200, self.visitor_lines(), head_only=head_only)
        if path.startswith("/result/"):
            result = self.server.sessions.result(path[len("/result/"):], self.headers.get("X-Secret", ""))
            return self.answer_json(200, result, head_only=head_only) if result else self.answer_text(404, "not found", head_only=head_only)
        if not head_only and self.server.sessions.open(path[1:]):
            return self.answer_page(head_only=False)
        self.answer_text(404, "This address is unknown or has expired.", head_only=head_only)

    def answer_page(self, head_only=False):
        if PAGE_PARTS[1]:
            block = render_noscript_block(self.visitor_details(), self.headers.get("User-Agent", ""))
            raw = PAGE_PARTS[0] + block + PAGE_PARTS[2]
        else:
            raw = PAGE[1]
        extra = {"Vary": "Accept-Encoding", "Accept-CH": ACCEPT_CH}
        if self._accepts_gzip():
            data = gzip.compress(raw, compresslevel=6)
            extra["Content-Encoding"] = "gzip"
        else:
            data = raw
        self.answer(200, "text/html", data, cache="no-store", extra_headers=extra, head_only=head_only)

    def visitor(self):
        # Behind Cloudflare every visitor comes from the tunnel; this header tells them apart.
        return self.headers.get("CF-Connecting-IP", self.client_address[0])

    def visitor_details(self):
        """Only what the visitor's own request says. Cloudflare adds location and data centre."""
        ip = clean_text(self.visitor(), 120)
        lat = clean_text(self.headers.get("CF-IPLatitude", ""), 30)
        lon = clean_text(self.headers.get("CF-IPLongitude", ""), 30)
        region = clean_text(self.headers.get("CF-Region", ""), 80)
        region_code = clean_text(self.headers.get("CF-Region-Code", ""), 20)
        if region and region_code and region_code != region:
            region = f"{region} ({region_code})"

        privacy = []
        if self.headers.get("Sec-GPC") == "1":
            privacy.append("Sec-GPC: 1")
        if self.headers.get("DNT") == "1":
            privacy.append("DNT: 1")

        hints = []
        for hdr, label in CLIENT_HINT_HEADERS:
            val = self.headers.get(hdr, "").strip()
            if val:
                hints.append(f"{label}={clean_text(val, 60)}")

        fetch_parts = [
            f"{k}={clean_text(self.headers.get(h, ''), 30)}"
            for h, k in (("Sec-Fetch-Site", "site"), ("Sec-Fetch-Mode", "mode"), ("Sec-Fetch-Dest", "dest"))
            if self.headers.get(h)
        ]

        tls_parts = [
            clean_text(self.headers.get("CF-TLS-Version", ""), 30),
            clean_text(self.headers.get("CF-TLS-Cipher", ""), 80),
        ]
        tls = " · ".join(p for p in tls_parts if p)

        asn = clean_text(self.headers.get("CF-IPASN", ""), 40)
        if asn and asn.isdigit():
            asn = f"AS{asn}"

        found = {
            "Your address": ip,
            "IP version": describe_ip(ip),
            "ASN / Network": asn,
            "Country": clean_text(self.headers.get("CF-IPCountry", ""), 20),
            "Continent": clean_text(self.headers.get("CF-IPContinent", ""), 20),
            "Region": region,
            "City": clean_text(self.headers.get("CF-IPCity", ""), 80),
            "Postal code": clean_text(self.headers.get("CF-Postal-Code", ""), 30),
            "Approximate coordinates": f"{lat}, {lon}" if lat and lon else "",
            "Server time zone": clean_text(self.headers.get("CF-Timezone", ""), 60),
            "Reached through": clean_text(self.headers.get("CF-Ray", "").partition("-")[2], 30),
            "Protocol": clean_text(parse_protocol(self.headers, self.request_version), 40),
            "TLS": tls,
            "Compression": clean_text(self.headers.get("Accept-Encoding", ""), 100),
            "Preferred languages": clean_text(self.headers.get("Accept-Language", ""), 200),
            "Privacy signal (HTTP)": ", ".join(privacy),
            "Client hints (HTTP)": "; ".join(hints)[:380],
            "Fetch metadata": ", ".join(fetch_parts),
        }
        return {k: v for k, v in found.items() if v and v != "XX"}

    def visitor_lines(self):
        rows = self.visitor_details()
        agent = clean_text(self.headers.get("User-Agent", ""), 300)
        if agent:
            rows["Browser or tool"] = agent
        width = max(map(len, rows)) + 2
        lines = [f"{label + ':':<{width}}{value}" for label, value in rows.items()]
        return "\n".join([*lines, "", "Open this site in a browser to see what your device reveals too.", ""])

    def do_POST(self):
        path = self.path.partition("?")[0]
        length = self.headers.get("Content-Length", "")
        if length == "" and path == "/new" and "Transfer-Encoding" not in self.headers:
            length = "0"
        if not (length.isascii() and length.isdigit()) or int(length) > MAX_REPORT:
            self.close_connection = True
            return self.answer_text(400, "bad request")
        body = self.rfile.read(int(length))
        if path == "/new":
            made = self.server.sessions.create(self.visitor())
            if not made:
                return self.answer_text(429, "too many")
            return self.answer_json(200, dict(zip(("code", "secret"), made)))
        try:
            report = clean(json.loads(body))
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
            return self.answer_text(400, "bad report")
        if self.server.sessions.report(path[1:], report):
            return self.answer_text(200, "ok")
        self.answer_text(404, "not found")

    def _accepts_gzip(self):
        return "gzip" in self.headers.get("Accept-Encoding", "").lower()

    def answer_asset(self, asset, cache="no-store", send_ch=False, head_only=False):
        kind, raw, gz, etag = asset
        extra = {"Vary": "Accept-Encoding"}
        if cache != "no-store":
            extra["ETag"] = etag
            inm = self.headers.get("If-None-Match", "")
            if inm and (inm.strip() == "*" or etag in inm):
                return self.answer(304, kind, b"", cache=cache, extra_headers=extra, head_only=True)
        if send_ch:
            extra["Accept-CH"] = ACCEPT_CH
        if gz is not None and self._accepts_gzip():
            extra["Content-Encoding"] = "gzip"
            return self.answer(200, kind, gz, cache=cache, extra_headers=extra, head_only=head_only)
        return self.answer(200, kind, raw, cache=cache, extra_headers=extra, head_only=head_only)

    def answer_text(self, status, text, head_only=False):
        self.answer(status, "text/plain", text.encode(), head_only=head_only)

    def answer_json(self, status, value, extra_headers=None, head_only=False):
        data = json.dumps(value, separators=(",", ":")).encode()
        headers = dict(extra_headers or {})
        if len(data) > 512 and self._accepts_gzip():
            data = gzip.compress(data, compresslevel=6)
            headers["Content-Encoding"] = "gzip"
            headers["Vary"] = "Accept-Encoding"
        self.answer(status, "application/json", data, extra_headers=headers, head_only=head_only)

    def answer(self, status, kind, data, cache="no-store", extra_headers=None, head_only=False):
        self.send_response(status)
        if status not in (204, 304):
            self.send_header("Content-Type", kind + "; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Referrer-Policy", "no-referrer")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        if not head_only and data:
            self.wfile.write(data)

    def log_message(self, *args):
        pass  # keeps visitors' addresses and codes out of the logs


class FastHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    request_queue_size = 128
    daemon_threads = True


def make_server(address="127.0.0.1", port=7864):
    server = FastHTTPServer((address, port), Handler)
    server.sessions = Sessions()
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=7864)
    make_server(port=parser.parse_args().port).serve_forever()
