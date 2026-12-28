"""inbox.py のテスト。実行: python -m unittest（tools/link-inbox の中で）"""

import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

import inbox

LINKEX = "https://www.linkex.io/f/share1"
GOFILE = "https://gofile.io/d/Abc123"
BUNKR = "https://bunkr.si/a/Abc123"
# サーバーが「止める頼み」を見に行く間隔（秒）。初めの 0.5 秒のままだと、テストを 1 件終えるたびにそれだけ待つ
POLL = 0.01


class FindLinks(unittest.TestCase):
    def test_文の中から出てきた順に拾い同じものは1つにする(self):
        text = f"これ {GOFILE}?x=1、と linkex.io/s/token_1 と {GOFILE} http://l2e.click/d/abcd"
        self.assertEqual(
            inbox.find_links(text),
            [("gofile", GOFILE), ("linkex", "https://linkex.io/s/token_1"), ("linkex", "https://l2e.click/d/abcd")],
        )

    def test_ファイルの指定は残す(self):
        self.assertEqual(inbox.find_links(f"{GOFILE}#file=f-1"), [("gofile", f"{GOFILE}#file=f-1")])

    def test_ほかのサイトのリンクも拾いJD2へ送る拡張機能に渡す(self):
        text = f"「{BUNKR}?page=2」とpixeldrain.com/u/Ab1です。(https://mega.nz/folder/Ab#Key),https://example.com/v/clip_(1).\n{BUNKR}?page=2"
        self.assertEqual(
            inbox.find_links(text),
            [
                ("gofile", f"{BUNKR}?page=2"),
                ("gofile", "https://pixeldrain.com/u/Ab1"),
                ("gofile", "https://mega.nz/folder/Ab#Key"),
                ("gofile", "https://example.com/v/clip_(1)"),
            ],
        )

    def test_並べて書いたリンクを分け中に入っているリンクは分けない(self):
        text = "https://a.example/1,https://b.example/2 https://c.example/?u=https://d.example/3"
        urls = [url for _, url in inbox.find_links(text)]
        self.assertEqual(urls, ["https://a.example/1", "https://b.example/2", "https://c.example/?u=https://d.example/3"])

    def test_形の違うLinkexとGofileのリンクやリンクでない文は拾わない(self):
        for text in [
            "https://www.linkex.io/about",
            "https://evil.gofile.io/d/Abc123",
            "https://gofile.io/",
            "me@example.com/x",
            "https://localhost/x",
            "https://[broken/x",
            "https://example.com/" + "a" * inbox.URL_MAX,
            "1/2 と 3.5",
            "",
        ]:
            self.assertEqual(inbox.find_links(text), [], text[:60])


class Waiting(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "state.json"
        self.now = 1000.0
        self.box = self.open()

    def open(self):
        return inbox.Inbox(self.path, clock=lambda: self.now)

    def test_足せたと返ってくるまで残り起動し直しても失わない(self):
        self.assertEqual(self.box.add(f"{LINKEX} {GOFILE}"), "受け取りました：Linkex 1件・Gofile 1件")
        self.box.take("linkex")
        again = self.open()
        [item] = again.take("linkex")
        self.assertEqual(item["url"], LINKEX)
        self.assertTrue(again.done(item["id"], True, "2件を追加しました"))
        self.assertEqual(self.open().take("linkex"), [])
        self.assertEqual(self.open().status()["recent"][0]["note"], "2件を追加しました")
        self.assertEqual(len(self.open().take("gofile")), 1)

    def test_足せなければ決まった回数まで試す(self):
        self.box.add(LINKEX)
        [item] = self.box.take("linkex")
        finals = [self.box.done(item["id"], False, "だめ") for _ in range(inbox.TRIES_MAX)]
        self.assertEqual(finals, [False] * (inbox.TRIES_MAX - 1) + [True])
        self.assertEqual(self.box.take("linkex"), [])
        self.assertFalse(self.box.status()["recent"][0]["ok"])
        self.assertTrue(self.box.done(item["id"], True, "もう無い"))

    def test_もう待っているものと上限を超えたものは足さない(self):
        self.box.add(LINKEX)
        self.assertEqual(self.box.add(LINKEX), "もう待っている 1件はそのままです")
        many = " ".join(f"https://gofile.io/d/Id{n}" for n in range(inbox.WAITING_MAX))
        self.assertIn("1件は受け取れませんでした", self.box.add(many))
        self.assertEqual(len(self.box.waiting), inbox.WAITING_MAX)

    def test_しばらく取りに来ていなければEdgeが開くのを待つと伝える(self):
        self.now += inbox.AWAY_SECONDS + 1
        self.box.take("gofile")
        reply = self.box.add(f"{LINKEX} {GOFILE}")
        self.assertIn("Linkex は、PC の Edge が開いたときに入ります", reply)
        self.assertEqual({w["app"]: w["away"] for w in self.box.status()["waiting"]}, {"Linkex": True, "Gofile": False})

    def test_ほかのサイトはドメインごとに数える(self):
        self.assertEqual(self.box.add(f"{BUNKR} {GOFILE} {BUNKR}2"), "受け取りました：bunkr.si 2件・Gofile 1件")
        [first, *_] = self.box.take("gofile")
        self.assertEqual(first["url"], BUNKR)
        self.box.done(first["id"], True, "ok")
        self.assertEqual(self.box.status()["recent"][0]["app"], "bunkr.si")
        self.now += inbox.AWAY_SECONDS + 1
        self.assertIn("bunkr.si は、PC の Edge が開いたときに入ります", self.box.add("https://bunkr.si/f/Other1"))

    def test_対応していないと返ってきたらもう試さない(self):
        self.box.add("https://example.com/x")
        [item] = self.box.take("gofile")
        self.assertTrue(self.box.done(item["id"], False, "対応していません", True))
        self.assertEqual(self.box.take("gofile"), [])
        self.assertFalse(self.box.status()["recent"][0]["ok"])

    def test_リンクが無ければためない(self):
        self.assertIn("見つかりませんでした", self.box.add("こんにちは"))
        self.assertFalse(self.path.exists())

    def test_記録が壊れていたら別の名前で残して空から始める(self):
        self.path.write_text("{こわれた", "utf-8")
        self.assertEqual(self.open().waiting, [])
        self.assertTrue(self.path.with_suffix(".broken.json").exists())


class Server(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.box = inbox.Inbox(Path(folder.name) / "state.json")
        # 空いているポートで待ち受けてから、そのポートで門番を作る
        self.gate = inbox.Gate(0)
        self.server = inbox.make_server(self.box, self.gate, 0)
        self.port = self.server.server_address[1]
        self.gate.__init__(self.port, ["pc", "pc.example.ts.net"], "me@example.com")
        threading.Thread(target=self.server.serve_forever, args=(POLL,), daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def call(self, method, path, body=None, host=None, **headers):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        self.addCleanup(conn.close)
        names = {"Host": host or f"127.0.0.1:{self.port}", "X-Link-Inbox": "1"}
        names |= {k.replace("_", "-"): v for k, v in headers.items()}
        conn.request(method, path, body, {k: v for k, v in names.items() if v is not None})
        res = conn.getresponse()
        return res.status, res.read().decode("utf-8")

    def test_送って取って返す(self):
        status, text = self.call("POST", "/add", json.dumps({"text": LINKEX}), Content_Type="application/json")
        self.assertEqual((status, text), (200, "受け取りました：Linkex 1件"))
        [item] = json.loads(self.call("GET", "/items?app=linkex")[1])["items"]
        done = json.dumps({"id": item["id"], "ok": True, "note": "ok"})
        self.assertEqual(json.loads(self.call("POST", "/done", done)[1]), {"final": True})
        self.assertEqual(json.loads(self.call("GET", "/items?app=linkex")[1]), {"items": []})

    def test_本文はJSONの一覧でもフォームでもただの文字でもよい(self):
        cases = [
            (json.dumps({"text": [GOFILE, LINKEX]}), "application/json", 2),
            ("text=https%3A%2F%2Fgofile.io%2Fd%2FForm1", "application/x-www-form-urlencoded", 1),
            ("見て https://gofile.io/d/Plain1", "text/plain", 1),
        ]
        for body, kind, count in cases:
            before = len(self.box.waiting)
            self.call("POST", "/add", body.encode("utf-8"), Content_Type=kind)
            self.assertEqual(len(self.box.waiting) - before, count, kind)

    def test_ほかの端末からは本人だけが送れて拡張機能の口は使えない(self):
        me = {"host": f"pc:{self.port}", "Tailscale_User_Login": "me@example.com"}
        self.assertEqual(self.call("GET", "/", **me)[0], 200)
        self.assertEqual(self.call("POST", "/add", LINKEX, **me)[0], 200)
        self.assertEqual(self.call("GET", "/status", **me)[0], 200)
        self.assertEqual(self.call("GET", "/items?app=linkex", **me)[0], 403)
        self.assertEqual(self.call("POST", "/done", "{}", **me)[0], 403)
        for login in ["other@example.com", None]:
            self.assertEqual(self.call("POST", "/add", LINKEX, host="pc.example.ts.net", Tailscale_User_Login=login)[0], 403)

    def test_よそのサイトからの頼みは断る(self):
        self.assertEqual(self.call("POST", "/add", LINKEX, X_Link_Inbox=None)[0], 403)
        self.assertEqual(self.call("POST", "/add", LINKEX, Origin="https://example.com")[0], 403)
        self.assertEqual(self.call("GET", "/status", host=f"rebind.example.com:{self.port}")[0], 403)
        self.assertEqual(self.call("OPTIONS", "/add", Origin="https://example.com")[0], 501)
        self.assertEqual(self.box.waiting, [])
        for origin in ["chrome-extension://abc", f"http://127.0.0.1:{self.port}"]:
            self.assertEqual(self.call("GET", "/ping", Origin=origin)[0], 200)

    def test_形の違う頼みで止まらない(self):
        self.assertEqual(self.call("POST", "/done", "[]")[0], 400)
        self.assertEqual(self.call("POST", "/add", b"x" * (inbox.BODY_MAX + 1))[0], 413)
        self.assertEqual(self.call("GET", "/items?app=other")[0], 404)
        self.assertEqual(self.call("GET", "/ping")[0], 200)


if __name__ == "__main__":
    unittest.main()
