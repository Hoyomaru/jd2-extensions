"""リンクの受け口。iPhone などから送ったリンクをためておき、拡張機能に渡す。

- 待ち受けるのは、この PC の中（127.0.0.1）だけ。ほかの端末からは Tailscale の serve を通して届く（install.ps1 が設定する）
- 拡張機能が 1 分ごとに取りに来る。足せたと返事が来るまでは消さないので、Edge や PC を閉じていても失わない
- 標準ライブラリだけで動く。記録は、このファイルと同じフォルダの state.json
- JD2 の様子を見て動かすのと、終わったらスリープするのは jd.py

使い方:  pythonw inbox.py        待ち受ける（install.ps1 がログオンのたびに起動する）
        python -m unittest      テスト（test_inbox.py）
"""

import json
import os
import re
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from jd import Control, JdError

HERE = Path(__file__).resolve().parent
PORT = 8750

# 取りに来る拡張機能。linkex は Linkex JD2 Manager、gofile は JD2 Link Manager（前の名前は Gofile JD2 Manager）。
# Linkex でないリンクは、どのサイトのものでも gofile に渡す。JD2 が対応しているかは、拡張機能が見分けて返す（0.18.0 から）
APPS = ("linkex", "gofile")
# 待っているリンクの上限・残しておく結果の数・足せないときに試す回数・1 回に受け取る大きさ
WAITING_MAX = 200
RECENT_MAX = 30
TRIES_MAX = 5
BODY_MAX = 64 * 1024
# 拡張機能がこの秒数取りに来なければ、Edge が閉じているとみなす（来るのは 1 分ごと）
AWAY_SECONDS = 150

# 1 つのリンクの長さの上限（これより長いものは拾わない）
URL_MAX = 2_000

# Linkex と Gofile は、拡張機能の読み取り方（share-url.ts・cnl.ts）と同じ形だけを受ける
LINKEX_RE = re.compile(
    r"(?<![\w.-])(?:https?://)?((?:www\.)?(?:linkex\.io|l2e\.click)/[fds]/[A-Za-z0-9_-]{4,64})", re.IGNORECASE
)
GOFILE_RE = re.compile(
    r"(?<![\w.-])(?:https?://)?(?:www\.)?gofile\.io/d/([A-Za-z0-9-]+)(?:[/?][^#\s]*)?(#file=[A-Za-z0-9-]+)?", re.IGNORECASE
)
# ほかのサイト：ASCII の URL の文字が続くところまで。https:// がない時は、前が文字・点・スラッシュなどでない「ドメイン/…」だけ
# re.ASCII：付けないと、大文字小文字を区別しない比べ方で ASCII の外の文字（ſ・K）が s・k と同じになり、s と k で切れる
OTHER_RE = re.compile(
    r"(?:https?://|(?<![\w./:@=%-])(?=(?:[a-z0-9-]+\.)+[a-z]{2,}/))[^\s<>\"'`{}|\\^\u0080-\U0010ffff]+", re.IGNORECASE | re.ASCII
)
OWN_HOSTS = re.compile(r"(?:.*\.)?(?:linkex\.io|l2e\.click|gofile\.io)", re.IGNORECASE)


def other_links(text):
    """Linkex・Gofile のほかのサイトのリンクを、(位置, URL) で返す"""
    for m in OTHER_RE.finditer(text):
        at = m.start()
        # カンマなどで並べた次のリンクを分ける
        for part in re.split(r"(?<=[,;)])(?=https?://)", m[0], flags=re.IGNORECASE):
            url = part.rstrip(".,;:!?")
            while url.endswith((")", "]")) and ("(" if url.endswith(")") else "[") not in url:
                url = url[:-1].rstrip(".,;:!?")
            if "://" not in url[:8]:
                url = f"https://{url}"
            try:
                host = urlsplit(url).hostname or ""
            except ValueError:
                host = ""
            if "." in host and not OWN_HOSTS.fullmatch(host) and len(url) <= URL_MAX:
                yield at, url
            at += len(part)


def find_links(text):
    """文の中のリンクを、(アプリ, URL) で出てきた順に返す。同じものは 1 つにする"""
    found = [(m.start(), "linkex", f"https://{m[1]}") for m in LINKEX_RE.finditer(text)]
    found += [(m.start(), "gofile", f"https://gofile.io/d/{m[1]}{m[2] or ''}") for m in GOFILE_RE.finditer(text)]
    found += [(at, "gofile", url) for at, url in other_links(text)]
    return list(dict.fromkeys((app, url) for _, app, url in sorted(found)))


def site_of(app, url):
    """画面に出すサイトの名前"""
    if app == "linkex":
        return "Linkex"
    host = (urlsplit(url).hostname or "").removeprefix("www.")
    return "Gofile" if host == "gofile.io" else host


class Inbox:
    """待っているリンクと、最近の結果。どのスレッドから呼んでもよい"""

    def __init__(self, path, clock=time.time):
        self.path = Path(path)
        self.clock = clock
        self.lock = threading.Lock()
        # 起動した直後は、まだ取りに来ていなくても「閉じている」とは言わない
        self.polled = dict.fromkeys(APPS, clock())
        self.waiting, self.recent = self._load()

    def _load(self):
        try:
            data = json.loads(self.path.read_text("utf-8"))
            return list(data["waiting"]), list(data["recent"])
        except FileNotFoundError:
            return [], []
        except (ValueError, KeyError, TypeError):
            # 壊れていたら、中身を確かめられるよう別の名前で残して、空から始める
            os.replace(self.path, self.path.with_suffix(".broken.json"))
            return [], []

    def _save(self):
        temp = self.path.with_suffix(".tmp")
        temp.write_text(json.dumps({"waiting": self.waiting, "recent": self.recent}, ensure_ascii=False), "utf-8")
        os.replace(temp, self.path)

    def _away(self, app):
        return self.clock() - self.polled[app] > AWAY_SECONDS

    def add(self, text):
        """リンクを拾ってためる。送った人に見せる文を返す"""
        links = find_links(text)
        if not links:
            return "リンクが見つかりませんでした"
        with self.lock:
            have = {item["url"] for item in self.waiting}
            fresh = [(app, url) for app, url in links if url not in have]
            taken = fresh[: WAITING_MAX - len(self.waiting)]
            for app, url in taken:
                self.waiting.append({"id": secrets.token_hex(8), "app": app, "url": url, "at": self.clock(), "tries": 0})
            if taken:
                self._save()
            counts, away = {}, []
            for app, url in taken:
                name = site_of(app, url)
                counts[name] = counts.get(name, 0) + 1
                if self._away(app) and name not in away:
                    away.append(name)
        lines = []
        if taken:
            lines.append("受け取りました：" + "・".join(f"{name} {n}件" for name, n in counts.items()))
        if len(links) > len(fresh):
            lines.append(f"もう待っている {len(links) - len(fresh)}件はそのままです")
        if len(fresh) > len(taken):
            lines.append(f"待っているリンクが多すぎるので、{len(fresh) - len(taken)}件は受け取れませんでした")
        if away:
            lines.append(f"{'・'.join(away)} は、PC の Edge が開いたときに入ります")
        return "\n".join(lines)

    def take(self, app):
        """アプリの分を渡す。まだ消さない（足せたと done で返ってくるまで残す）"""
        with self.lock:
            self.polled[app] = self.clock()
            return [{"id": i["id"], "url": i["url"]} for i in self.waiting if i["app"] == app]

    def done(self, item_id, ok, note, give_up=False):
        """拡張機能からの返事。もう試さないなら True（足せた・対応していないリンク・回数を使い切った・もう無い）"""
        with self.lock:
            item = next((i for i in self.waiting if i["id"] == item_id), None)
            if item is None:
                return True
            item["tries"] += 1
            item["note"] = note
            final = ok or give_up or item["tries"] >= TRIES_MAX
            if final:
                self.waiting.remove(item)
                result = {"app": item["app"], "url": item["url"], "at": self.clock(), "ok": ok, "note": note}
                self.recent = [result, *self.recent][:RECENT_MAX]
            self._save()
            return final

    def pending(self):
        """これから拡張機能が取りに来るリンクがあるか（Edge を閉じていて、取りに来ない分は数えない）"""
        with self.lock:
            return any(not self._away(i["app"]) for i in self.waiting)

    def status(self):
        """画面に出す様子"""
        with self.lock:
            return {
                "waiting": [
                    {"app": site_of(i["app"], i["url"]), "url": i["url"], "at": i["at"], "note": i.get("note", ""), "away": self._away(i["app"])}
                    for i in reversed(self.waiting)
                ],
                "recent": [{**r, "app": site_of(r["app"], r["url"])} for r in self.recent],
            }


class Gate:
    """だれからの頼みを受けるか。

    - この PC の中から：Host が 127.0.0.1・localhost のもの
    - ほかの端末から：Host がこの PC の Tailscale での名前で、Tailscale が付けるログイン名が本人のもの。
      リンクを送る・様子を見る・JD2 を動かす・終わったらスリープする、だけできる
    Host を決まった名前に限るのは、よそのサイトが名前解決をすり替えてここを呼ぶのを防ぐため
    """

    LOCAL_ONLY = {"/items", "/done"}

    def __init__(self, port, hosts=(), login=""):
        self.local = {f"127.0.0.1:{port}", f"localhost:{port}"}
        self.remote = {h.lower() for host in hosts for h in (host, f"{host}:{port}")}
        self.login = login

    def refuse(self, path, headers):
        """断る理由。受けてよければ None"""
        host = (headers.get("Host") or "").lower()
        if host in self.remote:
            if not self.login or headers.get("Tailscale-User-Login") != self.login:
                return "この端末のアカウントからは使えません"
            if path in self.LOCAL_ONLY:
                return "この PC の中からだけ使えます"
        elif host not in self.local:
            return "この宛先では受け付けません"
        # 画面そのもの（中身は決まった文だけ）のほかは、専用のヘッダーがあるものだけ。
        # よそのサイトのページは、許しなくこのヘッダーを付けて送れない
        if path != "/" and headers.get("X-Link-Inbox") != "1":
            return "X-Link-Inbox ヘッダーがありません"
        origin = headers.get("Origin")
        if origin and not origin.startswith("chrome-extension://") and origin.lower() != f"http://{host}":
            return "ほかのサイトからは使えません"
        return None


def read_text(body, content_type):
    """送られた本文から、リンクを探す文を取り出す（JSON・フォーム・ただの文字）"""
    text = body.decode("utf-8", "replace")
    if "json" in content_type:
        try:
            data = json.loads(text)
        except ValueError:
            return text
        # ショートカットは、入力が 2 つ以上あると一覧で送る。形を問わず、文字に戻して探す
        return json.dumps(data, ensure_ascii=False).replace('"', "\n")
    if "x-www-form-urlencoded" in content_type:
        return "\n".join(v for values in parse_qs(text).values() for v in values) or text
    return text


def make_server(inbox, gate, port=PORT, control=None):
    control = control or Control(pending=inbox.pending)

    class Handler(BaseHTTPRequestHandler):
        timeout = 20

        def log_message(self, *args):
            pass  # pythonw では書き出す先が無い

        def reply(self, status, body, kind="text/plain"):
            data = body if isinstance(body, bytes) else body.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", f"{kind}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.end_headers()
            self.wfile.write(data)

        def json(self, data):
            self.reply(200, json.dumps(data, ensure_ascii=False), "application/json")

        def allowed(self, path):
            why = gate.refuse(path, self.headers)
            if why:
                self.reply(403, why)
            return not why

        def read_body(self):
            """本文を読む。長すぎるときと、長さが読めないときは None"""
            try:
                size = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                size = -1
            if 0 <= size <= BODY_MAX:
                return self.rfile.read(size)
            self.close_connection = True
            # 読み残したまま閉じると、断った理由が相手に届かないことがあるので、ある程度までは読み捨てる
            left = min(max(size, 0), BODY_MAX * 16)
            while left > 0 and (chunk := self.rfile.read(min(left, BODY_MAX))):
                left -= len(chunk)
            return None

        def do_GET(self):
            url = urlsplit(self.path)
            if not self.allowed(url.path):
                return
            if url.path == "/":
                self.reply(200, (HERE / "page.html").read_bytes(), "text/html")
            elif url.path == "/ping":
                self.json({"ok": True})
            elif url.path == "/status":
                self.json(inbox.status())
            elif url.path == "/jd":
                try:
                    self.json(control.status())
                except JdError as e:
                    self.reply(502, str(e))
            elif url.path == "/items" and (app := parse_qs(url.query).get("app", [""])[0]) in APPS:
                self.json({"items": inbox.take(app)})
            else:
                self.reply(404, "ありません")

        def do_POST(self):
            path = urlsplit(self.path).path
            body = self.read_body()
            if not self.allowed(path):
                return
            if body is None:
                self.reply(413, "送る文が長すぎます")
                return
            if path == "/add":
                self.reply(200, inbox.add(read_text(body, self.headers.get("Content-Type", "").lower())))
            elif path == "/jd":
                try:
                    message = control.act(json.loads(body)["do"])
                    if message is None:
                        self.reply(400, "知らない頼みです")
                    else:
                        self.json({**control.status(), "message": message})
                except (ValueError, KeyError, TypeError):
                    self.reply(400, "形が違います")
                except JdError as e:
                    self.reply(502, str(e))
            elif path == "/done":
                try:
                    data = json.loads(body)
                    item_id, ok, note = str(data["id"]), data["ok"] is True, str(data.get("note", ""))[:500]
                    give_up = data.get("giveUp") is True
                except (ValueError, KeyError, TypeError):
                    self.reply(400, "形が違います")
                    return
                self.json({"final": inbox.done(item_id, ok, note, give_up)})
            else:
                self.reply(404, "ありません")

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def main():
    config = {}
    if (HERE / "config.json").exists():
        config = json.loads((HERE / "config.json").read_text("utf-8-sig"))
    port = int(config.get("port", PORT))
    gate = Gate(port, config.get("hosts", []), config.get("login", ""))
    make_server(Inbox(HERE / "state.json"), gate, port).serve_forever()


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # pythonw では画面に出ないので、理由をファイルに残す
        (HERE / "error.log").write_text(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {type(e).__name__}: {e}\n", "utf-8")
        sys.exit(1)
