"""jd.py のテスト。実行: python -m unittest（tools/link-inbox の中で）。本物の JD2 は呼ばず、本当にスリープもしない"""

import http.client
import json
import socket
import tempfile
import threading
import time
import unittest
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
from urllib.parse import unquote, urlsplit

import inbox
import jd

# サーバーが「止める頼み」を見に行く間隔（秒）。初めの 0.5 秒のままだと、テストを 1 件終えるたびにそれだけ待つ
POLL = 0.01


def link(uuid=1, host="gofile.io", loaded=0, total=100, **more):
    return {"uuid": uuid, "name": "見せない名前.zip", "host": host, "bytesLoaded": loaded, "bytesTotal": total, "enabled": True, **more}


RUNNING = {"running": True}
DONE = {"finished": True, "statusIconKey": "true"}
FAILED = {"statusIconKey": "false"}


class FakeJd:
    """JD2 の作り物。calls に頼まれたことを、reads に見られた回数を、slept に待った秒数を残す

    gate を入れると、一覧を読む所で、gate が開くまで待たせる。change を入れると、頼みのあと、様子を change 回見られてから state を変える
    """

    def __init__(self, links=(), state="RUNNING", speed=0):
        self.links, self.state, self.speed = list(links), state, speed
        self.queue, self.collecting, self.offline = [], False, False
        self.calls, self.reads, self.slept = [], Counter(), []
        self.gate, self.reading, self.change = None, threading.Event(), None

    def sleep(self, seconds):
        self.slept.append(seconds)

    def call(self, path, *params, wait=None, until=None):
        if self.offline:
            raise jd.JdOffline
        name = path.split("/")[1]
        if path in READS:
            self.reads[name] += 1
        else:
            self.calls.append((name, *params))
        if name == "getCurrentState" and self.change:
            left, state = self.change
            self.change = (left - 1, state) if left else None
            self.state = self.state if left else state
        if name == "queryLinks" and (gate := self.gate):
            found = self.links
            self.reading.set()
            gate.wait(5)
            return found
        return {
            "downloadcontroller/getSpeedInBps": self.speed,
            "downloadcontroller/getCurrentState": self.state,
            "downloadsV2/queryLinks": self.links,
            "extraction/getQueue": self.queue,
            "linkgrabberv2/isCollecting": self.collecting,
        }.get(path)


READS = {
    "downloadcontroller/getSpeedInBps",
    "downloadcontroller/getCurrentState",
    "downloadsV2/queryLinks",
    "extraction/getQueue",
    "linkgrabberv2/isCollecting",
}


class FakePc:
    def __init__(self):
        self.idle, self.busy, self.slept, self.error = 9999, False, 0, None

    def untouched(self):
        return self.idle

    def working(self):
        return self.busy

    def suspend(self):
        self.slept += 1
        return self.error


class Status(unittest.TestCase):
    def test_リンクを様子ごとに数え残りの大きさと時間を出す(self):
        links = [
            link(1, loaded=40, **RUNNING),
            link(2, host="bunkr.si"),
            link(3, total=-1),
            link(4, loaded=100, **DONE),
            link(5, loaded=30, **DONE),
            link(6, **FAILED),
            link(7, host="bunkr.si", skipped=True),
            link(8, **{"enabled": False}),
        ]
        s = jd.summarize(links, speed=10)
        self.assertEqual(s["count"], {"running": 1, "waiting": 2, "failed": 2, "cut": 1, "disabled": 1, "done": 1})
        self.assertEqual((s["left"], s["unknown"], s["eta"]), (160, 1, 16))
        self.assertEqual(
            s["sites"], [{"site": "bunkr.si", "left": 1, "failed": 1}, {"site": "gofile.io", "left": 2, "failed": 2}]
        )

    def test_ファイルの名前とリンクの番号は渡さない(self):
        control = jd.Control(FakeJd([link(77, **FAILED)]), sleeper=jd.Sleeper(lambda: None, FakePc(), start_thread=False))
        text = json.dumps(control.status(), ensure_ascii=False)
        self.assertNotIn("見せない名前", text)
        self.assertNotIn("stuck", text)

    def test_JD2につながらなくてもスリープと空きの様子は出す(self):
        fake = FakeJd()
        fake.offline = True
        s = jd.Control(fake).status()
        self.assertEqual(s["jd"], "off")
        self.assertIn("drives", s)
        self.assertFalse(s["sleep"]["armed"])

    def test_続けて見る間はJD2を呼び直さない(self):
        now = [0.0]
        fake = FakeJd([link()])
        control = jd.Control(fake, clock=lambda: now[0])
        control.status()
        fake.links = []
        self.assertEqual(control.status()["count"]["waiting"], 1)
        now[0] += jd.SHARE_SECONDS + 1
        self.assertEqual(control.status()["count"]["waiting"], 0)

    def test_読んでいる途中に来た人は同じ結果を分け合う(self):
        now = [0.0]
        fake = FakeJd([link()])
        fake.gate = threading.Event()
        control = jd.Control(fake, clock=lambda: now[0])
        got = []
        people = [threading.Thread(target=lambda: got.append(control.status()["count"]["waiting"])) for _ in range(5)]
        people[0].start()
        self.assertTrue(fake.reading.wait(5))
        now[0] += 60  # 読むのに時間がかかっても、後から来た人が、もう一度読み始めない
        for p in people[1:]:
            p.start()
        time.sleep(0.05)
        self.assertEqual(got, [])
        fake.gate.set()
        for p in people:
            p.join(5)
        self.assertEqual((got, fake.reads["queryLinks"]), ([1] * 5, 1))
        # 読み始めから時間がたっているので、次に来た人には読み直して見せる
        fake.links = []
        self.assertEqual(control.status()["count"]["waiting"], 0)

    def test_読めなかったときも待っている人を残さず次は読み直す(self):
        now = [0.0]
        fake = FakeJd([link()])
        control = jd.Control(fake, clock=lambda: now[0])
        with mock.patch.object(fake, "call", side_effect=jd.JdError("だめ")):
            for _ in range(2):
                with self.assertRaises(jd.JdError):
                    control.status()
        now[0] += jd.SHARE_SECONDS + 1
        self.assertEqual(control.status()["count"]["waiting"], 1)


class Act(unittest.TestCase):
    def test_一時停止を解いてから始め停止する(self):
        fake = FakeJd([link(**RUNNING)])
        control = jd.Control(fake)
        self.assertEqual(control.act("pause"), "一時停止しました")
        self.assertEqual(control.act("start"), "ダウンロードを始めました")
        self.assertEqual(control.act("stop"), "停止しました")
        self.assertEqual(fake.calls, [("pause", True), ("pause", False), ("start",), ("pause", False), ("stop",)])

    def test_失敗とスキップだけをもう一度試す(self):
        fake = FakeJd([link(1, **FAILED), link(2, skipped=True), link(3), link(4, **DONE), link(5, enabled=False)])
        control = jd.Control(fake)
        self.assertEqual(control.act("retry"), "2 件をもう一度試します")
        self.assertEqual(fake.calls, [("resumeLinks", [1, 2], []), ("start",)])
        fake.links, fake.calls = [link(3)], []
        self.assertEqual(control.act("retry"), "失敗しているものはありません")
        self.assertEqual(fake.calls, [])

    def test_様子が変わったらすぐ返し変わらなければ決まった時間で切り上げる(self):
        fake = FakeJd([link(**RUNNING)])
        control = jd.Control(fake)
        fake.change = (1, "PAUSE")
        control.act("pause")
        self.assertEqual((fake.slept, fake.reads["getCurrentState"]), ([0.05], 2))
        for what, state in [("start", "STOPPED_STATE"), ("stop", "STOPPING")]:
            fake.state, fake.slept, fake.reads = state, [], Counter()
            control.act(what)
            self.assertAlmostEqual(sum(fake.slept), jd.SETTLE_SECONDS, places=1)
            self.assertLessEqual(sum(fake.slept), jd.SETTLE_SECONDS)
            self.assertEqual(fake.reads, {"getCurrentState": 4})

    def test_押した後は押す前に読み始めた様子を使わない(self):
        fake = FakeJd([link(**RUNNING)])
        fake.gate = threading.Event()
        control = jd.Control(fake)
        old = []
        reader = threading.Thread(target=lambda: old.append(control.status()["state"]))
        reader.start()
        self.assertTrue(fake.reading.wait(5))
        gate, fake.gate, fake.state = fake.gate, None, "PAUSE"
        control.act("pause")  # 前の人が読んでいる途中でも、待たずに動かす
        self.assertEqual(control.status()["state"], "paused")
        gate.set()
        reader.join(5)
        self.assertEqual(old, ["running"])
        self.assertEqual(control.status()["state"], "paused")

    def test_押してつながらなければもう一度確かめて待たせない(self):
        fake = FakeJd()
        control = jd.Control(fake)
        control.status()
        fake.offline = True
        control.act("start")
        with mock.patch.object(fake, "call", side_effect=AssertionError):
            self.assertEqual(control.status()["jd"], "off")

    def test_知らない頼みとつながらない時(self):
        fake = FakeJd()
        control = jd.Control(fake)
        self.assertIsNone(control.act("exitJD"))
        fake.offline = True
        self.assertEqual(control.act("retry"), "JD2 につながりません")
        self.assertEqual(control.act("start"), "JD2 につながりません")


class Sleep(unittest.TestCase):
    def setUp(self):
        self.now = 1000.0
        self.pc = FakePc()
        self.fake = FakeJd([link(**RUNNING)])
        self.pending = False
        self.control = jd.Control(self.fake, clock=lambda: self.now, pending=lambda: self.pending)
        self.sleeper = jd.Sleeper(self.control.busy, self.pc, clock=lambda: self.now, start_thread=False)
        self.control.sleeper = self.sleeper

    def wait(self, seconds):
        """様子を見ながら時間を進める"""
        for _ in range(0, seconds, jd.Sleeper.EVERY):
            self.now += jd.Sleeper.EVERY
            if self.sleeper.armed:
                self.sleeper.tick()

    def note(self):
        return self.sleeper.status()["note"]

    def test_頼まれていなければ寝かせない(self):
        self.fake.links = []
        self.assertFalse(self.sleeper.status()["armed"])
        self.control.act("sleep")
        self.control.act("awake")
        self.wait(3600)
        self.assertEqual(self.pc.slept, 0)

    def test_全部終わってしばらくしてから1回だけスリープする(self):
        self.control.act("sleep")
        self.wait(600)
        self.assertIn("残り 1 件", self.note())
        self.fake.links = [link(loaded=100, **DONE), link(2, **FAILED)]
        self.wait(120)
        self.assertEqual(self.pc.slept, 0)
        self.assertIn("スリープします", self.note())
        self.wait(120)
        self.assertEqual(self.pc.slept, 1)
        self.assertFalse(self.sleeper.status()["armed"])
        self.assertIn("スリープしました", self.note())
        self.wait(3600)
        self.assertEqual(self.pc.slept, 1)

    def test_次の件が入ったら数え直す(self):
        self.control.act("sleep")
        self.fake.links = []
        self.wait(160)
        self.fake.links = [link()]
        self.wait(40)
        self.fake.links = []
        self.wait(160)
        self.assertEqual(self.pc.slept, 0)
        self.wait(60)
        self.assertEqual(self.pc.slept, 1)

    def test_展開中や読み取り中やJD2につながらない間は待つ(self):
        self.control.act("sleep")
        self.fake.links = []
        for change in [{"queue": [1]}, {"collecting": True}, {"offline": True}]:
            for key, value in change.items():
                before = getattr(self.fake, key)
                setattr(self.fake, key, value)
                self.wait(600)
                self.assertEqual(self.pc.slept, 0, key)
                setattr(self.fake, key, before)
        self.pending = True
        self.wait(600)
        self.assertEqual(self.pc.slept, 0)

    def test_止めたままなら寝かせずそのことを伝える(self):
        self.fake.state = "STOPPED_STATE"
        self.control.act("sleep")
        self.wait(3600)
        self.assertEqual(self.pc.slept, 0)
        self.assertIn("止まったまま", self.note())

    def test_PCが使われている間とほかの作業中は待つ(self):
        self.fake.links = []
        self.control.act("sleep")
        self.pc.idle = 10
        self.wait(600)
        self.assertIn("使われている", self.note())
        self.pc.idle, self.pc.busy = 9999, True
        self.wait(600)
        self.assertIn("ほかの作業", self.note())
        self.assertEqual(self.pc.slept, 0)
        self.pc.busy = False
        self.wait(20)
        self.assertEqual(self.pc.slept, 1)

    def test_別の理由で寝て起きた直後には寝かせない(self):
        self.fake.links = []
        self.control.act("sleep")
        self.wait(100)
        self.now += 8 * 3600
        self.sleeper.tick()
        self.assertEqual(self.pc.slept, 0)
        self.assertIn("このままならスリープします", self.note())

    def test_できなければ理由を出す(self):
        self.fake.links = []
        self.pc.error = "スリープできませんでした（Windows のエラー 5）"
        self.control.act("sleep")
        self.wait(300)
        self.assertEqual(self.note(), self.pc.error)
        self.assertFalse(self.sleeper.status()["armed"])

    def test_見張りは頼まれている間だけ動く(self):
        ticks = threading.Semaphore(0)
        sleeper = jd.Sleeper(lambda: ticks.release() or "待ち", self.pc)
        sleeper.arm()
        self.assertTrue(ticks.acquire(timeout=5))
        sleeper.disarm()
        for t in threading.enumerate():
            if t.name.startswith("Thread") and t.daemon and "_watch" in t.name:
                t.join(5)
                self.assertFalse(t.is_alive())


class Call(unittest.TestCase):
    """本物の JD2 と同じく、ときどき接続を切るサーバーを呼ぶ"""

    def setUp(self):
        test = self
        self.drops, self.status, self.seen = 0, 200, []
        self.hangs, self.stops, self.gap, self.closing = 0, 0, 0, threading.Event()
        self.addCleanup(self.closing.set)

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                test.seen.append((self.path, self.headers.get("Origin")))
                if test.drops:
                    test.drops -= 1
                    self.close_connection = True
                    self.connection.shutdown(socket.SHUT_RDWR)
                    return
                if test.hangs:  # 何も応えない
                    test.hangs -= 1
                    self.close_connection = True
                    test.closing.wait(5)
                    return
                body = json.dumps({"data": 5}).encode()
                self.send_response(test.status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if test.stops:  # 応え始めてから止まる
                    test.stops -= 1
                    self.close_connection = True
                    test.closing.wait(5)
                    return
                size = 1 if test.gap else len(body)  # 大きい一覧の代わりに、少しずつ届ける
                for i in range(0, len(body), size):
                    time.sleep(test.gap)
                    self.wfile.write(body[i : i + size])

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, args=(POLL,), daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.jd = jd.Jd(f"http://127.0.0.1:{self.server.server_address[1]}", sleep=lambda s: None)

    def test_切られたら呼び直し引数はJSONで渡す(self):
        self.drops = 3
        self.assertEqual(self.jd.call("downloadsV2/resumeLinks", [1, 2], []), 5)
        self.assertEqual(len(self.seen), 4)
        url, origin = self.seen[-1]
        self.assertEqual(unquote(urlsplit(url).query), "[1, 2]&[]")
        self.assertIsNone(origin)  # JD2 は Origin の付いた頼みを断る

    def test_ずっと切られるか動いていなければつながらない(self):
        self.drops = 99
        with self.assertRaises(jd.JdOffline):
            self.jd.call("jd/version")
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            free = s.getsockname()[1]
        began = time.monotonic()
        with self.assertRaises(jd.JdOffline):
            jd.Jd(f"http://127.0.0.1:{free}", sleep=lambda s: None).call("jd/version")
        self.assertLess(time.monotonic() - began, 1)  # Windows にまかせると、断られるまで約 2 秒かかる

    def test_2回応えなければ固まっているとみなす(self):
        self.hangs = 99
        with self.assertRaises(jd.JdOffline):
            self.jd.call("downloadcontroller/getSpeedInBps", wait=0.2)
        self.assertEqual(len(self.seen), 2)

    def test_たまたま応えなかったり応答の途中で止まったりしたら呼び直す(self):
        self.hangs, self.stops = 1, 3
        self.assertEqual(self.jd.call("downloadcontroller/getSpeedInBps", wait=0.2), 5)
        self.assertEqual(len(self.seen), 5)

    def test_時刻を過ぎたら呼び直さないが届いている途中では切らない(self):
        self.jd.sleep = time.sleep
        self.drops = 99
        began = time.monotonic()
        with self.assertRaises(jd.JdOffline):
            self.jd.call("downloadsV2/queryLinks", until=began + 0.2)
        self.assertLess(time.monotonic() - began, 1)
        self.drops, self.gap = 0, 0.08
        self.assertEqual(self.jd.call("downloadsV2/queryLinks", wait=0.5, until=time.monotonic() + 0.3), 5)

    def test_JD2のエラーはそのまま伝える(self):
        self.status = 400
        with self.assertRaises(jd.JdError):
            self.jd.call("downloadcontroller/start")


class Page(unittest.TestCase):
    """画面からの口（inbox.py の /jd）"""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.fake = FakeJd([link(**RUNNING)], speed=5)
        box = inbox.Inbox(Path(folder.name) / "state.json")
        gate = inbox.Gate(0)
        server = inbox.make_server(box, gate, 0, jd.Control(self.fake))
        self.port = server.server_address[1]
        gate.__init__(self.port, ["pc.example.ts.net"], "me@example.com")
        threading.Thread(target=server.serve_forever, args=(POLL,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def call(self, method, body=None, login="me@example.com", **headers):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        self.addCleanup(conn.close)
        names = {"Host": "pc.example.ts.net", "X-Link-Inbox": "1", "Tailscale-User-Login": login, **headers}
        conn.request(method, "/jd", body, {k: v for k, v in names.items() if v})
        res = conn.getresponse()
        return res.status, res.read().decode("utf-8")

    def test_本人の端末からは見て動かせる(self):
        status, text = self.call("GET")
        self.assertEqual((status, json.loads(text)["count"]["running"]), (200, 1))
        status, text = self.call("POST", json.dumps({"do": "pause"}))
        self.assertEqual((status, json.loads(text)["message"]), (200, "一時停止しました"))
        self.assertEqual(self.fake.calls, [("pause", True)])

    def test_ほかの人やよそのサイトや形の違う頼みでは動かさない(self):
        body = json.dumps({"do": "stop"})
        self.assertEqual(self.call("POST", body, login="other@example.com")[0], 403)
        self.assertEqual(self.call("POST", body, login=None)[0], 403)
        self.assertEqual(self.call("POST", body, Origin="https://example.com")[0], 403)
        self.assertEqual(self.call("POST", body, **{"X-Link-Inbox": ""})[0], 403)
        for bad in ['{"do": "exitJD"}', '{"do": ["stop"]}', "[]", "{", ""]:
            self.assertEqual(self.call("POST", bad)[0], 400, bad)
        self.assertEqual(self.fake.calls, [])


if __name__ == "__main__":
    unittest.main()
