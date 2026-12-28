"""JD2（JDownloader 2）の様子を見て、動かす。iPhone で開く画面（page.html）の「ダウンロード」の欄のため。

- 呼ぶのは、この PC の JD2 のローカル API（詳細設定の Deprecated Api）だけ
- ファイルの名前は画面に渡さない。渡すのは、数・大きさ・サイトの名前だけ
- 「終わったらスリープ」は、落とすものがなくなり、PC がしばらく使われていない時だけ寝かせる（Sleeper）
"""

import ctypes
import json
import shutil
import socket
import string
import struct
import sys
import threading
import time
from collections import Counter
from concurrent.futures import Future
from http.client import HTTPConnection, HTTPException
from urllib.parse import quote, urlsplit

BASE = "http://127.0.0.1:3128"
# 同じ様子を使い回す秒数。画面をいくつも開いていても、JD2 を呼びすぎないように
SHARE_SECONDS = 2
# JD2 の返事が止まったまま待つ秒数。リンクの一覧は、大きいと応え始めるまで時間がかかるので長くする
ANSWER_SECONDS = 5
LIST_SECONDS = 8
# 1 回の問い合わせで、JD2 に頼み続ける秒数の上限（page.html が返事をあきらめる 40 秒より短くする）
WHOLE_SECONDS = 30
# ボタンの後、様子が変わるのを待つ秒数の上限と、見に行く間隔（だんだんあける。変わらなくても 4 回まで）
SETTLE_SECONDS = 0.7
SETTLE_STEPS = (0.05, 0.1, 0.2, 0.35)
LINK_FIELDS = {
    **dict.fromkeys(["host", "bytesLoaded", "bytesTotal", "finished", "running", "enabled", "skipped", "status"], True),
    "maxResults": -1,
    "startAt": 0,
}
STATES = {"RUNNING": "running", "PAUSE": "paused", "STOPPING": "stopping"}


class JdOffline(Exception):
    """JD2 につながらない（起動していない・Deprecated Api がオフ）"""


class JdError(Exception):
    """JD2 がエラーを返した"""


class Connection(HTTPConnection):
    """この PC の中へつなぐ。だれも待ち受けていなければ、すぐに断られる

    Windows は、断られても約 2 秒つなぎ直してから知らせる。この PC の中では待っても変わらないので、つなぎ直しを切る
    （Node.js も同じことをしている）。短い秒数で見切るのと違い、PC が混んでいても、動いている JD2 を取り違えない
    """

    def connect(self):
        self.sock = socket.socket()
        self.sock.settimeout(self.timeout)
        if hasattr(ctypes, "windll"):
            # SIO_TCP_INITIAL_RTO に {待つ時間は決めない, つなぎ直さない} を渡す。効かなくても、断られるのが遅くなるだけ
            never = struct.pack("HBx", 0xFFFF, 0xFE)
            handle, size = ctypes.c_void_p(self.sock.fileno()), ctypes.byref(ctypes.c_ulong())
            ctypes.windll.ws2_32.WSAIoctl(handle, 0x98000011, never, len(never), None, 0, size, None, None)
        self.sock.connect((self.host, self.port))


class Jd:
    def __init__(self, base=BASE, sleep=time.sleep):
        self.host = urlsplit(base).netloc
        self.sleep = sleep

    def call(self, path, *params, wait=ANSWER_SECONDS, until=None):
        """JD2 を呼んで、応答の data を返す。wait：返事が止まったまま待つ秒数。until：これを過ぎたらもう頼まない（time.monotonic の時刻）

        JD2 は負荷に関係なく接続の 2〜3 割をいきなり切り、ときどき応答の途中で止まるので、少し待って呼び直す
        （packages/jd2-common/src/request.ts と同じ）。ただし、何も応えないことが 2 回あれば、固まっているとみなしてやめる。
        このファイルで使う頼みは、どれも 2 回届いても困らない
        """
        query = "&".join(quote(json.dumps(p)) for p in params)
        until = until or time.monotonic() + WHOLE_SECONDS
        silent = 0
        for attempt in range(8):
            if attempt:
                self.sleep(max(0, min(0.1 * 2 ** (attempt - 1), 1, until - time.monotonic())))
            left = until - time.monotonic()
            if left <= 0:
                break
            conn = Connection(self.host, timeout=min(wait, left))
            answered = False
            try:
                conn.connect()
                sock = conn.sock
                conn.request("GET", f"/{path}" + (f"?{query}" if query else ""), headers={"Connection": "close"})
                with conn.getresponse() as res:
                    answered = True
                    if res.status >= 300:
                        raise JdError(f"JD2 のエラー（HTTP {res.status}）")
                    sock.settimeout(wait)  # 応え始めたら、until を過ぎても、届き続けている間は受け取る
                    return json.loads(res.read()).get("data")
            except ConnectionRefusedError:
                if attempt:
                    break  # だれも待ち受けていない
            except TimeoutError:
                silent += not answered
                if silent == 2:
                    break
            except (OSError, HTTPException, ValueError):
                pass
            finally:
                conn.close()
        raise JdOffline


def link_state(link):
    """1 つのリンクの様子。分け方は拡張機能の jdLinkState（src/utils/jd2.ts）と同じ

    done：完了 / cut：完了になったが、受け取った量が足りない / failed：失敗・スキップで止まっている /
    disabled：無効にしてある / running：落とし中 / waiting：順番待ち・やり直し待ち
    """
    failed = link.get("statusIconKey") == "false"
    total, loaded = link.get("bytesTotal") or -1, link.get("bytesLoaded") or 0
    if link.get("finished") and not failed:
        return "cut" if 0 < total and loaded < total else "done"
    if failed:
        return "failed"
    if link.get("enabled") is False:
        return "disabled"
    if link.get("skipped"):
        return "failed"
    return "running" if link.get("running") else "waiting"


def summarize(links, speed):
    """リンクの一覧を、数と残りの大きさにまとめる"""
    count, left, unknown = Counter(), 0, 0
    sites = {}
    for link in links:
        state = link_state(link)
        count[state] += 1
        site = sites.setdefault(link.get("host") or "?", {"left": 0, "failed": 0})
        if state in ("running", "waiting"):
            site["left"] += 1
            total = link.get("bytesTotal") or -1
            if total > 0:
                left += max(0, total - (link.get("bytesLoaded") or 0))
            else:
                unknown += 1
        elif state in ("failed", "cut"):
            site["failed"] += 1
    return {
        "count": {s: count[s] for s in ("running", "waiting", "failed", "cut", "disabled", "done")},
        "left": left,
        "unknown": unknown,
        "eta": round(left / speed) if speed > 0 and left else None,
        "sites": [{"site": name, **s} for name, s in sorted(sites.items()) if s["left"] or s["failed"]],
    }


class Control:
    """画面に出す様子（status）と、画面からの頼み（act）。どのスレッドから呼んでもよい"""

    def __init__(self, jd=None, clock=time.monotonic, sleeper=None, pending=lambda: False):
        self.jd = jd or Jd()
        self.clock = clock
        # 受け口に、これから拡張機能が取りに来るリンクがあるか
        self.pending = pending
        self.sleeper = sleeper or Sleeper(self.busy)
        self.lock = threading.Lock()
        # いちばん新しい読み取り：（読み始めた時刻, 結果）。まだ読んでいる途中のこともある
        self.shared = None

    def _state(self, until):
        return STATES.get(self.jd.call("downloadcontroller/getCurrentState", until=until), "stopped")

    def _read(self):
        until = self.clock() + WHOLE_SECONDS
        try:
            speed = self.jd.call("downloadcontroller/getSpeedInBps", until=until) or 0
            state = self._state(until)
            links = self.jd.call("downloadsV2/queryLinks", LINK_FIELDS, wait=LIST_SECONDS, until=until) or []
            return {
                "jd": "ok",
                "state": state,
                "speed": speed,
                **summarize(links, speed if state == "running" else 0),
                "extracting": len(self.jd.call("extraction/getQueue", until=until) or []),
                "reading": bool(self.jd.call("linkgrabberv2/isCollecting", until=until)),
                "stuck": [x["uuid"] for x in links if link_state(x) == "failed"],
            }
        except JdOffline:
            return {"jd": "off"}

    def _shared(self, fresh=False):
        """JD2 の様子。だれかが読んでいる途中なら、その結果をいっしょに待つ。fresh なら、必ずこれから読む

        読むのに何秒もかかることがあるので、その間は lock を持たない。使い回す秒数は、読み始めから数える
        （読み終わりから数えると、時間のかかった古い様子を、新しいものとして見せてしまう）
        """
        with self.lock:
            now = self.clock()
            began, result = self.shared or (now, None)
            mine = fresh or result is None or (result.done() and now - began > SHARE_SECONDS)
            if mine:
                result = Future()
                self.shared = (now, result)
        if mine:
            try:
                result.set_result(self._read())
            except BaseException as e:  # 結果を入れないと、いっしょに待っている人がずっと待つ
                result.set_exception(e)
        return result.result()

    def status(self, fresh=False):
        jd = {k: v for k, v in self._shared(fresh).items() if k != "stuck"}
        return {**jd, "drives": drives(), "sleep": self.sleeper.status()}

    def act(self, what):
        """頼みを実行して、画面に出す文を返す。知らない頼みなら None"""
        if what == "sleep":
            self.sleeper.arm()
            return "終わったらスリープします"
        if what == "awake":
            self.sleeper.disarm()
            return "スリープを取り消しました"
        run, after = {
            "start": (self._start, "running"),
            "pause": (self._pause, "paused"),
            "stop": (self._stop, "stopped"),
            "retry": (self._retry, None),
        }.get(what, (None, None))
        if not run:
            return None
        known = None
        try:
            message = run()
            self._settle(after)
        except JdOffline:
            message, known = "JD2 につながりません", Future()
            known.set_result({"jd": "off"})  # 今わかったので、もう一度確かめて待たせない
        finally:
            # 押す前に読み始めた様子は、もう使わない（次に見る人が、読み直す）
            with self.lock:
                self.shared = known and (self.clock(), known)
        return message

    def _settle(self, after):
        """JD2 は頼みを順番に片付けるので、様子が after に変わるまで少し待つ。after が無ければ、決まった時間だけ待つ"""
        if after is None:
            return self.jd.sleep(SETTLE_SECONDS)
        until = self.clock() + SETTLE_SECONDS
        for step in SETTLE_STEPS:
            try:
                if self._state(until) == after:
                    return None
            except JdOffline:
                return None  # 応えが遅いだけのこともある。つながるかは、この後に様子を読む所で決まる
            self.jd.sleep(max(0, min(step, until - self.clock())))
        return None

    def _start(self):
        # 一時停止の間は「始める」が効かないので、先に解く（一時停止で絞った速度も、これで元に戻る）
        self.jd.call("downloadcontroller/pause", False)
        self.jd.call("downloadcontroller/start")
        return "ダウンロードを始めました"

    def _pause(self):
        self.jd.call("downloadcontroller/pause", True)
        return "一時停止しました"

    def _stop(self):
        self.jd.call("downloadcontroller/pause", False)
        self.jd.call("downloadcontroller/stop")
        return "停止しました"

    def _retry(self):
        stuck = self._shared(fresh=True).get("stuck")
        if stuck is None:
            raise JdOffline
        if not stuck:
            return "失敗しているものはありません"
        # 落とした分は残り、続きから動く（失敗とスキップのものだけに効く）
        self.jd.call("downloadsV2/resumeLinks", stuck, [])
        self.jd.call("downloadcontroller/start")
        return f"{len(stuck)} 件をもう一度試します"

    def busy(self):
        """まだ寝かせられない理由。もう何もなければ None"""
        s = self._shared()
        if s["jd"] == "off":
            return "JD2 につながらないので、待っています"
        left = s["count"]["running"] + s["count"]["waiting"]
        if left and s["state"] == "stopped":
            return f"残り {left} 件が止まったままです。始めるか、スリープを取り消してください"
        if left:
            return f"残り {left} 件が終わるのを待っています"
        if s["extracting"]:
            return "書庫を展開しているので、待っています"
        if s["reading"] or self.pending():
            return "新しいリンクを読んでいるので、待っています"
        return None


class Sleeper:
    """「終わったら PC をスリープ」。頼まれている間だけ、ときどき様子を見る

    落とすものがなくなって QUIET 秒たち（拡張機能が次の件を渡すまでの間を、終わりと取り違えないため）、
    PC が UNTOUCHED 秒使われていなければ、1 回だけスリープする。頼みは記録しない（受け口が起動し直したら忘れる）
    """

    EVERY = 20
    QUIET = 180
    UNTOUCHED = 300

    def __init__(self, busy, pc=None, clock=time.time, start_thread=True):
        self.busy = busy
        self.pc = pc or Pc()
        self.clock = clock
        self.start_thread = start_thread
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.turn = 0
        self.armed = False
        self.note = ""
        self.quiet_since = None
        self.seen = None

    def status(self):
        with self.lock:
            return {"armed": self.armed, "note": self.note}

    def arm(self):
        with self.lock:
            if self.armed:
                return
            self.armed, self.note, self.quiet_since, self.seen = True, "様子を見ています", None, None
            self.turn += 1
            turn = self.turn
        self.wake.clear()
        if self.start_thread:
            threading.Thread(target=self._watch, args=(turn,), daemon=True).start()

    def disarm(self):
        with self.lock:
            self.armed, self.note = False, ""
        self.wake.set()

    def _watch(self, turn):
        while self.armed and self.turn == turn:
            try:
                self.tick()
            except Exception as e:  # ここで止まると、頼んだのに寝ないままになるので、理由を出して次の回にまた見る
                self._say(f"様子を見られませんでした（{type(e).__name__}）")
            self.wake.wait(self.EVERY)

    def _say(self, note):
        with self.lock:
            if self.armed:
                self.note = note

    def tick(self):
        now = self.clock()
        # 間が大きくあいたのは、ほかの理由でスリープしていた時など。前の様子は使わず、数え直す
        if self.seen is None or not 0 <= now - self.seen <= self.EVERY * 6:
            self.quiet_since = None
        self.seen = now
        reason = self.busy()
        if reason:
            self.quiet_since = None
            return self._say(reason)
        if self.quiet_since is None:
            self.quiet_since = now
        if now - self.quiet_since < self.QUIET:
            return self._say(f"落とすものがなくなりました。{self.QUIET // 60} 分このままならスリープします")
        if self.pc.untouched() < self.UNTOUCHED:
            return self._say(f"PC が使われているので、{self.UNTOUCHED // 60} 分触られなくなるのを待っています")
        if self.pc.working():
            return self._say("PC がほかの作業をしているので、終わるのを待っています")
        with self.lock:
            if not self.armed:  # 見ている間に取り消された
                return None
            self.armed = False
            self.note = f"{time.strftime('%H:%M', time.localtime(now))} にスリープしました"
        error = self.pc.suspend()
        if error:
            with self.lock:
                self.note = error
        return None


class Pc:
    """この PC（Windows）の様子と、スリープ"""

    # これより CPU が動いていれば、ほかの作業（動画の解析など）をしているとみなす（0〜1）
    CPU_BUSY = 0.25

    def untouched(self):
        """キーボードとマウスが触られていない秒数"""

        class LastInput(ctypes.Structure):
            _fields_ = [("size", ctypes.c_uint), ("tick", ctypes.c_uint32)]

        info = LastInput(ctypes.sizeof(LastInput))
        if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info)):
            return 0
        return ((ctypes.windll.kernel32.GetTickCount() - info.tick) & 0xFFFFFFFF) / 1000

    def working(self):
        """ほかのソフトが動いているか：「動いている間は寝かせないで」と頼んでいる（動画の再生など）か、CPU を使っている"""
        flags = ctypes.c_uint32()
        system_execution_state = 16
        asked = ctypes.WinDLL("powrprof").CallNtPowerInformation(
            system_execution_state, None, 0, ctypes.byref(flags), ctypes.sizeof(flags)
        )
        return (asked == 0 and flags.value & 0b11 != 0) or self._cpu(5) > self.CPU_BUSY

    @staticmethod
    def _cpu(seconds):
        """これから seconds 秒間の、CPU の使われ方（0〜1）"""

        def times():
            idle, kernel, user = ctypes.c_uint64(), ctypes.c_uint64(), ctypes.c_uint64()
            ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
            return idle.value, kernel.value + user.value  # kernel は idle を含む

        idle, total = times()
        time.sleep(seconds)
        idle2, total2 = times()
        return 1 - (idle2 - idle) / max(1, total2 - total)

    def suspend(self):
        """スリープする。目が覚めるまで戻らない。できなければ、その理由を返す"""
        lib = ctypes.WinDLL("powrprof", use_last_error=True)
        lib.SetSuspendState.argtypes = [ctypes.c_ubyte] * 3
        lib.SetSuspendState.restype = ctypes.c_ubyte
        # 休止状態にはしない・ほかのソフトに断らせない・決まった時刻に起きる設定は残す
        if lib.SetSuspendState(0, 0, 0):
            return None
        return f"スリープできませんでした（Windows のエラー {ctypes.get_last_error()}）"


# 空きが少ないとみなす量（この大きさより少ないか、この割合より少ない）
LOW_BYTES = 20 * 10**9
LOW_RATIO = 0.1
# これより小さいドライブは、クラウドの仮想ドライブなどとみなして出さない
SMALL_DRIVE = 32 * 10**9


def drives():
    """この PC の中のドライブの空き。ネットワークのドライブは出さない"""
    if sys.platform != "win32":  # テストは Linux の CI でも動かす
        return []
    fixed = 3
    found = []
    for letter in string.ascii_uppercase:
        if ctypes.windll.kernel32.GetDriveTypeW(f"{letter}:\\") != fixed:
            continue
        try:
            usage = shutil.disk_usage(f"{letter}:\\")
        except OSError:
            continue
        if usage.total >= SMALL_DRIVE:
            low = usage.free < LOW_BYTES or usage.free < usage.total * LOW_RATIO
            found.append({"name": f"{letter}:", "free": usage.free, "size": usage.total, "low": low})
    return found
