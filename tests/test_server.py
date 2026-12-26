import gzip
import http.client
import json
import re
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402

REPORT = {"width": 393, "height": 852, "scale": 3, "pageWidth": 393, "pageHeight": 700,
          "touchPoints": 5, "details": {"Device": {"Likely device": "Test\x1b[31m"}}}


class SessionsTest(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.sessions = server.Sessions(clock=lambda: self.now)

    def test_result_needs_the_secret_and_is_read_once(self):
        code, secret = self.sessions.create("a")
        self.assertIsNone(self.sessions.result(code, "wrong"))
        self.assertIsNone(self.sessions.result(code, "\xe9"))
        self.assertEqual(self.sessions.result(code, secret), {"opened": False, "report": None})
        self.assertTrue(self.sessions.open(code))
        self.assertTrue(self.sessions.report(code, REPORT))
        self.assertFalse(self.sessions.report(code, {"other": 1}))
        self.assertEqual(self.sessions.result(code, secret), {"opened": True, "report": REPORT})
        self.assertIsNone(self.sessions.result(code, secret))

    def test_expires(self):
        code, secret = self.sessions.create("a")
        self.now = server.KEEP_SECONDS + 1
        self.assertFalse(self.sessions.open(code))
        self.assertIsNone(self.sessions.result(code, secret))

    def test_limits(self):
        for _ in range(server.MAX_PER_VISITOR):
            self.assertTrue(self.sessions.create("a"))
        self.assertIsNone(self.sessions.create("a"))
        self.assertTrue(self.sessions.create("b"))
        self.now = server.KEEP_SECONDS + 1
        self.assertTrue(self.sessions.create("a"))


class SiteTest(unittest.TestCase):
    def setUp(self):
        self.site = server.make_server(port=0)
        threading.Thread(target=self.site.serve_forever, daemon=True).start()
        self.addCleanup(self.site.server_close)
        self.addCleanup(self.site.shutdown)

    def request(self, path, data=None, **headers):
        url = f"http://127.0.0.1:{self.site.server_port}{path}"
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=5) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.read()

    def test_whole_round(self):
        made = json.loads(self.request("/new", b"")[1])
        status, page = self.request("/" + made["code"])
        self.assertEqual(status, 200)
        self.assertIn(b"/main.js", page)
        self.assertEqual(self.request("/" + made["code"], json.dumps(REPORT).encode())[0], 200)
        self.assertEqual(self.request("/result/" + made["code"])[0], 404)
        result = json.loads(self.request("/result/" + made["code"], **{"X-Secret": made["secret"]})[1])
        self.assertEqual(result["report"]["width"], 393)
        self.assertEqual(result["report"]["details"]["Device"]["Likely device"], "Test[31m")  # no control characters

    def test_static_files_and_headers(self):
        for path, kind in (("/", "text/html"), ("/main.js", "text/javascript"), ("/probes.js", "text/javascript"), ("/style.css", "text/css")):
            with urllib.request.urlopen(f"http://127.0.0.1:{self.site.server_port}{path}", timeout=5) as r:
                self.assertIn(kind, r.headers["Content-Type"])
                self.assertIn("script-src 'self'", r.headers["Content-Security-Policy"])
                self.assertEqual(r.headers["X-Frame-Options"], "DENY")
                if path == "/":
                    self.assertIn("Sec-CH-UA", r.headers["Accept-CH"])
                    self.assertEqual(r.headers["Cache-Control"], "no-store")
                else:
                    self.assertTrue(r.headers["ETag"])
                    self.assertIn("max-age=", r.headers["Cache-Control"])

    def test_every_file_reference_has_the_version(self):
        names = [n[1:] for n in server.STATIC]
        found = 0
        for path in ("/", *server.STATIC):
            text = self.request(path)[1].decode()
            for name in names:
                self.assertNotIn(f'"/{name}"', text, f"{path} refers to {name} without a version")
                found += text.count(f'"/{name}?v=')
        self.assertGreaterEqual(found, 5)
        address = re.search(r'src="(/main\.js\?v=\w+)"', self.request("/")[1].decode()).group(1)
        self.assertEqual(self.request(address)[0], 200)

    def test_version_changes_with_any_file(self):
        with tempfile.TemporaryDirectory() as folder:
            page, script = Path(folder, "index.html"), Path(folder, "a.js")
            page.write_text('<script src="/a.js"></script>')
            script.write_text("1")
            before = server.load_static(Path(folder))["/index.html"]
            self.assertEqual(before, server.load_static(Path(folder))["/index.html"])
            script.write_text("2")
            self.assertNotEqual(before, server.load_static(Path(folder))["/index.html"])

    def test_gzip_etag_head_and_keepalive(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.site.server_port, timeout=5)
        try:
            conn.request("GET", "/main.js", headers={"Accept-Encoding": "gzip"})
            r1 = conn.getresponse()
            body1 = r1.read()
            self.assertEqual(r1.status, 200)
            self.assertEqual(r1.getheader("Content-Encoding"), "gzip")
            self.assertIn(b"collectSlow", gzip.decompress(body1))
            etag = r1.getheader("ETag")
            self.assertTrue(etag)

            # Reuse same HTTP/1.1 connection for conditional GET -> 304 Not Modified.
            conn.request("GET", "/main.js", headers={"If-None-Match": etag})
            r2 = conn.getresponse()
            self.assertEqual(r2.status, 304)
            self.assertEqual(r2.read(), b"")

            # HEAD on same persistent connection.
            conn.request("HEAD", "/style.css", headers={"Accept-Encoding": "gzip"})
            r3 = conn.getresponse()
            self.assertEqual(r3.status, 200)
            self.assertEqual(r3.read(), b"")
            self.assertGreater(int(r3.getheader("Content-Length")), 0)
        finally:
            conn.close()

    def test_myinfo(self):
        status, body = self.request("/myinfo", **{
            "CF-Connecting-IP": "203.0.113.7", "CF-IPCountry": "IN", "User-Agent": "curl/8.0\x1b[31m"})
        text = body.decode()
        self.assertEqual(status, 200)
        self.assertRegex(text, r"(?m)^Your address: +203\.0\.113\.7$")
        self.assertRegex(text, r"(?m)^Country: +IN$")
        self.assertRegex(text, r"(?m)^Browser or tool: +curl/8\.0")
        self.assertNotIn("\x1b", text, "a terminal must not get control codes")
        self.assertTrue(text.endswith("\n"))

    def test_me(self):
        headers = {
            "CF-Connecting-IP": "203.0.113.7",
            "CF-IPCountry": "IN",
            "CF-IPCity": "Mumbai",
            "CF-Region": "Maharashtra",
            "CF-Region-Code": "MH",
            "CF-Timezone": "Asia/Kolkata",
            "CF-Ray": "abc-BOM",
            "CF-Visitor": '{"scheme":"https"}',
            "CF-IPASN": "13335",
            "CF-TLS-Version": "TLSv1.3",
            "Accept-Encoding": "gzip, br, zstd",
            "Sec-GPC": "1",
            "Sec-CH-UA-Platform": '"Linux"',
            "User-Agent": "TestBrowser/1.0",
        }
        url = f"http://127.0.0.1:{self.site.server_port}/me"
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=5) as r:
            self.assertTrue(r.headers["X-Server-Time"].isdigit())
            self.assertEqual(len(r.headers["X-UA-Hash"]), 16)
            me = json.loads(r.read())
        self.assertEqual((me["Your address"], me["Country"], me["Reached through"]), ("203.0.113.7", "IN", "BOM"))
        self.assertEqual(me["IP version"], "IPv4 (private)")
        self.assertEqual(me["ASN / Network"], "AS13335")
        self.assertEqual(me["TLS"], "TLSv1.3")
        self.assertEqual(me["City"], "Mumbai")
        self.assertEqual(me["Region"], "Maharashtra (MH)")
        self.assertEqual(me["Server time zone"], "Asia/Kolkata")
        self.assertEqual(me["Protocol"], "HTTPS (HTTP/1.1)")
        self.assertEqual(me["Privacy signal (HTTP)"], "Sec-GPC: 1")
        self.assertIn("Platform=", me["Client hints (HTTP)"])
        self.assertNotIn("Country", json.loads(self.request("/me")[1]))

    def test_noscript_ssr_and_ping(self):
        status, page = self.request("/", **{"CF-Connecting-IP": "198.51.100.9", "User-Agent": "<script>alert(1)</script>"})
        self.assertEqual(status, 200)
        self.assertIn(b"<noscript>", page)
        self.assertIn(b"198.51.100.9", page)
        self.assertIn(b"&lt;script&gt;alert(1)&lt;/script&gt;", page)
        self.assertNotIn(b"<script>alert(1)</script>", page)

        conn = http.client.HTTPConnection("127.0.0.1", self.site.server_port, timeout=5)
        try:
            conn.request("GET", "/ping")
            resp = conn.getresponse()
            self.assertEqual(resp.status, 204)
            self.assertEqual(resp.read(), b"")
            self.assertTrue(resp.getheader("X-Server-Time").isdigit())
        finally:
            conn.close()

    def test_unknown_addresses(self):
        self.assertEqual(self.request("/")[0], 200)
        for path in ("/abcdef", "/result/abcdef", "/result/", "/favicon.ico", "/../etc/passwd", "/server.py", "/static/main.js", "/index.html"):
            self.assertEqual(self.request(path)[0], 404, path)
        self.assertEqual(self.request("/abcdef", json.dumps(REPORT).encode())[0], 404)

    def test_bad_reports(self):
        code = json.loads(self.request("/new", b"")[1])["code"]
        for bad in (b"", b"nope", b"[]", b"{}", b"x" * 20000, b"[" * 15000, json.dumps(REPORT | {"width": "wide"}).encode(),
                    json.dumps(REPORT | {"details": "text"}).encode(), json.dumps(REPORT | {"details": {"a": {"b": 1}}}).encode(),
                    json.dumps(REPORT | {"details": {str(i): {} for i in range(21)}}).encode(),
                    json.dumps(REPORT | {"scale": -1}).encode(), json.dumps(REPORT | {"width": float("nan")}).encode()):
            self.assertEqual(self.request("/" + code, bad)[0], 400, bad[:40])


if __name__ == "__main__":
    unittest.main()
