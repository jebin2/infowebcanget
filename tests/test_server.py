import json
import sys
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
        for path, kind in (("/", "text/html"), ("/main.js", "text/javascript"), ("/style.css", "text/css")):
            with urllib.request.urlopen(f"http://127.0.0.1:{self.site.server_port}{path}", timeout=5) as r:
                self.assertIn(kind, r.headers["Content-Type"])
                self.assertIn("script-src 'self'", r.headers["Content-Security-Policy"])

    def test_me(self):
        me = json.loads(self.request("/me", **{"CF-Connecting-IP": "203.0.113.7", "CF-IPCountry": "IN", "CF-Ray": "abc-BOM"})[1])
        self.assertEqual((me["Your address"], me["Country"], me["Reached through"]), ("203.0.113.7", "IN", "BOM"))
        self.assertNotIn("Country", json.loads(self.request("/me")[1]))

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
