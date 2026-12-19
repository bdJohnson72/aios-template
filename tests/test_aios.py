"""End-to-end checks on the demo: a server on a free port, demo data, every route. Run: python3 -m unittest discover tests"""
import http.client, json, os, sys, threading, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))
sys.path.insert(0, ROOT)
os.environ["AIOS_MODE"] = "demo"
import config  # noqa: E402
from demo import fake  # noqa: E402
fake.install()
import aios_sources, server  # noqa: E402

aios_sources.SYNC = True   # refresh on the calling thread: no race with the first read
server.Handler.log_message = lambda self, fmt, *args: None


class Demo(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = server.make_server(0)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def get(self, path, host=None, method="GET"):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        c.request(method, path, headers={"Host": host or "127.0.0.1:%d" % self.port})
        r = c.getresponse()
        body = r.read()
        c.close()
        return r.status, dict(r.getheaders()), body

    def api(self):
        st, _, body = self.get("/api/aios")
        self.assertEqual(st, 200)
        return json.loads(body)

    def test_tabs_and_mode(self):
        d = self.api()
        self.assertEqual(d["mode"], "demo")
        self.assertEqual(d["tabs"], list(config.TABS))

    def test_needs_you_lists_bot_items_waiting_on_you(self):
        n = self.api()["tiles"]["needs"]
        self.assertEqual(n["status"], "ok", n.get("error"))
        self.assertEqual(n["data"]["open"], 5)
        first = n["data"]["top"][0]   # oldest first, and three days old is overdue
        self.assertEqual((first["bot"], first["number"], first["red"]), ("Inbox Sorter", 7, True))
        self.assertEqual(first["options"][0], "Unsubscribe all")   # the recommended reply leads
        self.assertEqual(n["data"]["fixing"], 2)

    def test_jobs_flags_the_failed_and_the_unloaded(self):
        j = {x["name"]: x for x in self.api()["tiles"]["jobs"]["data"]["jobs"]}
        self.assertEqual(j["weather-sync"]["last_exit"], 1)
        self.assertFalse(j["photo-dedupe"]["loaded"])
        self.assertEqual(j["morning-digest"]["schedule"], "Mon to Fri 7:00")

    def test_shell_page_is_self_contained(self):
        st, h, html = self.get("/aios/")
        self.assertEqual(st, 200)
        self.assertIn("connect-src 'self'", h["Content-Security-Policy"])
        self.assertNotIn(b"https://", html)
        self.assertNotIn(b"innerHTML = d", html)

    def test_orbit_and_vault_panels_answer(self):
        st, _, body = self.get("/api/panel/orbit-panel/orbit.snapshot")
        snap = json.loads(body)["result"]
        self.assertEqual((st, len(snap["planets"]), len(snap["bots"])), (200, 4, 3))
        self.assertEqual(len(snap["decide"]["items"]), 5)
        st, _, body = self.get("/api/panel/vault-graph/graph.get")
        self.assertEqual(st, 200)
        self.assertGreater(len(json.loads(body)["result"]["ids"]), 40)
        self.assertEqual(self.get("/aios/panel/orbit-panel/")[0], 200)

    def test_only_reads_and_only_this_host(self):
        self.assertEqual(self.get("/api/aios", host="evil.example:%d" % self.port)[0], 421)
        self.assertEqual(self.get("/api/aios", method="POST")[0], 405)
        st, _, body = self.get("/api/panel/orbit-panel/orbit.answer")
        self.assertTrue(json.loads(body)["read_only"])

    def test_panel_files_stay_inside_the_panel_folder(self):
        for p in ("/aios/panel/orbit-panel/../../aios.ini", "/aios/panel/orbit-panel/%2e%2e/%2e%2e/aios.ini", "/aios/panel/nope/index.html"):
            self.assertIn(self.get(p)[0], (403, 404), p)


if __name__ == "__main__":
    unittest.main()
