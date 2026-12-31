"""手元にあるファイルから、Linkex JD2 Manager の「ダウンロード済みの記録」を作る。

Linkex の中身の印は「先頭 10MiB の MD5」と「ファイルの大きさ」でできている（2026-12-31 に、手元の実物で確かめた）。
同じ計算を手元のファイルにして、拡張機能の「読み込む」で足せる形に書き出す。

ファイルは読むだけで、変えない・消さない・送らない。ファイルの名前と場所は、画面にも書き出すファイルにも覚え書きにも残さない
（次に同じ所を調べるために、自分で選んだフォルダの場所だけは settings.json に覚える）。
標準ライブラリだけで動く。
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import sqlite3
import stat
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Iterator

HEAD_BYTES = 10 * 1024 * 1024
CHUNK = 1024 * 1024
EXPORT_KIND = 'linkex-jd2/downloaded-hashes'
RECORD_NAME = '手元にあるファイル'
HERE = Path(__file__).resolve().parent
EXTENSION_NAME = 'Linkex JD2 Manager'
# 置いた記録を自分で取り込む最初の版
AUTO_IMPORT_SINCE = (2, 20, 0)

# 落としている途中のファイル。名前が変わった後に読めばよいので、数えない
PARTIAL_EXT = {'.part', '.crdownload', '.partial', '.download', '.tmp', '.!qb'}
SKIP_DIRS = {'$recycle.bin', 'system volume information'}
# 中身がクラウドにだけある（読むとダウンロードが始まる）ファイルの印
CLOUD_ONLY = 0x1000 | 0x40000 | 0x400000


def long_path(path: str) -> str:
    """260 文字を超える場所も開けるようにする（Windows だけ）"""
    if os.name != 'nt':
        return os.path.abspath(path)
    path = os.path.abspath(path)
    if path.startswith('\\\\?\\'):
        return path
    if path.startswith('\\\\'):
        return '\\\\?\\UNC\\' + path[2:]
    return '\\\\?\\' + path


def content_hash(path: str) -> tuple[str, int]:
    """Linkex と同じ形の印（<先頭 10MiB の MD5>_<大きさ>）と、大きさ。読んでいる間に変わったら OSError"""
    md5 = hashlib.md5(usedforsecurity=False)
    with open(path, 'rb', buffering=0) as f:
        before = os.fstat(f.fileno())
        left = min(before.st_size, HEAD_BYTES)
        while left > 0:
            data = f.read(min(CHUNK, left))
            if not data:
                raise OSError('読んでいる間に短くなりました')
            md5.update(data)
            left -= len(data)
        after = os.fstat(f.fileno())
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise OSError('読んでいる間に変わりました')
    return f'{md5.hexdigest()}_{before.st_size}', before.st_size


def find_files(root: str, counts: Counter) -> Iterator[tuple[str, os.stat_result]]:
    """フォルダの中のファイルを順に返す。リンクの先へは行かない"""
    pending = [root]
    while pending:
        try:
            with os.scandir(pending.pop()) as it:
                entries = sorted(it, key=lambda e: e.name)
        except OSError:
            counts['folder_error'] += 1
            continue
        dirs = []
        for e in entries:
            try:
                st = e.stat(follow_symlinks=False)
                reparse = getattr(st, 'st_reparse_tag', 0)
                if e.is_symlink() or reparse == getattr(stat, 'IO_REPARSE_TAG_MOUNT_POINT', -1):
                    counts['link'] += 1
                elif stat.S_ISDIR(st.st_mode):
                    if e.name.lower() not in SKIP_DIRS:
                        dirs.append(e.path)
                elif stat.S_ISREG(st.st_mode):
                    if os.path.splitext(e.name)[1].lower() in PARTIAL_EXT:
                        counts['partial'] += 1
                    elif st.st_size == 0:
                        counts['empty'] += 1
                    elif getattr(st, 'st_file_attributes', 0) & CLOUD_ONLY:
                        counts['cloud'] += 1
                    else:
                        yield e.path, st
            except OSError:
                counts['file_error'] += 1
        pending.extend(reversed(dirs))


class Cache:
    """前に計算した分の覚え書き。場所は元に戻せない形（ハッシュ）にして入れる"""

    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.db.execute('CREATE TABLE IF NOT EXISTS files (key BLOB PRIMARY KEY, size INTEGER, mtime INTEGER, hash TEXT)')
        self.saved_at = time.monotonic()

    @staticmethod
    def key(path: str) -> bytes:
        return hashlib.blake2b(os.path.normcase(path).encode('utf-8', 'surrogatepass'), digest_size=16).digest()

    def get(self, path: str, st: os.stat_result) -> str | None:
        row = self.db.execute('SELECT size, mtime, hash FROM files WHERE key = ?', (self.key(path),)).fetchone()
        return row[2] if row and row[:2] == (st.st_size, st.st_mtime_ns) else None

    def put(self, path: str, st: os.stat_result, value: str) -> None:
        self.db.execute('REPLACE INTO files VALUES (?, ?, ?, ?)', (self.key(path), st.st_size, st.st_mtime_ns, value))
        # 途中で止めても、ほとんど読み直さずに続けられるように
        if time.monotonic() - self.saved_at > 5:
            self.db.commit()
            self.saved_at = time.monotonic()

    def close(self) -> None:
        self.db.commit()
        self.db.close()


def collect(roots: list[str], cache: Cache, progress=lambda counts: None) -> tuple[dict[str, dict], Counter]:
    records: dict[str, dict] = {}
    counts: Counter = Counter()
    for root in roots:
        for path, st in find_files(root, counts):
            value = cache.get(path, st)
            if value:
                counts['cached'] += 1
            else:
                try:
                    value, size = content_hash(path)
                except OSError:
                    counts['file_error'] += 1
                    continue
                counts['read'] += 1
                counts['read_bytes'] += min(size, HEAD_BYTES)
                # 見つけた後に変わっていたら、覚えない（次に読み直す）
                if size == st.st_size:
                    cache.put(path, st, value)
            counts['files'] += 1
            at = max(0, int(st.st_mtime * 1000))
            if value not in records or records[value]['at'] < at:
                records[value] = {'name': RECORD_NAME, 'at': at}
            progress(counts)
    return records, counts


def without_nested(roots: list[str]) -> list[str]:
    """同じフォルダや、ほかの指定の中にあるフォルダを省く（2 回読まないように）"""
    kept: list[str] = []
    for root in sorted(roots, key=len):
        r = os.path.normcase(root).rstrip('\\/') + os.sep
        if not any(r.startswith(os.path.normcase(k).rstrip('\\/') + os.sep) for k in kept):
            kept.append(root)
    return kept


def write_export(path: Path, records: dict[str, dict], now_ms: int) -> None:
    """書き終わってから名前を付ける（途中までのファイルを読み込ませないように）"""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    data = {'kind': EXPORT_KIND, 'version': 1, 'exportedAt': now_ms, 'hashes': records}
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
    os.replace(tmp, path)


def default_cache() -> Path:
    base = os.environ.get('LOCALAPPDATA') or Path.home() / '.cache'
    return Path(base) / 'linkex-owned' / 'cache.db'


def load_settings(path: Path) -> dict:
    """前に選んだフォルダ（folders）と、拡張機能のフォルダ（extension）"""
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def save_settings(path: Path, settings: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(settings, ensure_ascii=False), encoding='utf-8')


def extension_version(folder: Path) -> tuple[int, ...] | None:
    """Linkex JD2 Manager のフォルダなら、その版。違えば None"""
    try:
        manifest = json.loads((folder / 'manifest.json').read_text(encoding='utf-8'))
        if manifest['name'] != EXTENSION_NAME:
            return None
        return tuple(int(n) for n in manifest['version'].split('.'))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def deliver(folder: Path, records: dict[str, dict], now_ms: int) -> None:
    """拡張機能のフォルダに置く。拡張機能は目印（owned.json）を見て取り込むので、目印は最後に書く"""
    write_export(folder / 'owned-data.json', records, now_ms)
    tmp = folder / 'owned.json.tmp'
    tmp.write_text(json.dumps({'exportedAt': now_ms}), encoding='utf-8')
    os.replace(tmp, folder / 'owned.json')


@contextlib.contextmanager
def dialogs():
    """選ぶ窓を、ほかの窓の手前に出すための土台"""
    import tkinter

    root = tkinter.Tk()
    root.withdraw()
    root.attributes('-topmost', True)
    try:
        yield root
    finally:
        root.destroy()


def ask_folders(root) -> list[str]:
    """窓を 1 回出す。まとめて選べる窓を使えなければ、1 つだけ選べる窓にする"""
    from tkinter import filedialog

    title = '調べるフォルダを選んでください（Ctrl や Shift を押しながらで、まとめて選べます）'
    if os.name == 'nt':
        try:
            from folder_dialog import ask_folders as ask

            return ask(title, root.winfo_id())
        except (ImportError, OSError):
            pass
    folder = filedialog.askdirectory(parent=root, title='調べるフォルダを選んでください', mustexist=True)
    return [folder] if folder else []


def pick_folders() -> list[str]:
    """調べるフォルダを選ぶ窓を出す。ほかの場所のフォルダも、続けて足せる"""
    from tkinter import messagebox

    folders: list[str] = []
    with dialogs() as root:
        while picked := ask_folders(root):
            folders += [f for f in map(os.path.normpath, picked) if f not in folders]
            if not messagebox.askyesno('フォルダを選ぶ', f'{len(folders)} 個選びました。ほかの場所のフォルダも足しますか？', parent=root):
                break
    return folders


def pick_extension() -> str:
    from tkinter import filedialog

    with dialogs() as root:
        return filedialog.askdirectory(parent=root, title='Linkex JD2 Manager のフォルダ（manifest.json がある所）を選んでください', mustexist=True)


def choose_folders(settings: dict) -> list[str]:
    """前と同じフォルダを調べるか、選び直すかを聞く"""
    saved = settings.get('folders')
    if saved:
        answer = input(f'前と同じ {len(saved)} 個のフォルダを調べます。Enter で始めます（選び直すなら 1 と打って Enter）: ')
        if answer.strip() not in ('1', '１'):
            return saved
    print('フォルダを選ぶ窓を開きます。')
    return pick_folders()


def find_extension(settings: dict) -> Path | None:
    """拡張機能のフォルダ。前に選んだ所・この道具の隣の順に探し、無ければ選んでもらう"""
    for folder in (settings.get('extension'), HERE.parent / 'linkex-jd2-manager'):
        if folder and extension_version(Path(folder)):
            return Path(folder)
    print('Linkex JD2 Manager のフォルダを選ぶ窓を開きます（初めの 1 回だけ）。')
    folder = pick_extension()
    if folder and extension_version(Path(folder)):
        return Path(folder)
    print('Linkex JD2 Manager のフォルダではないので、自動では取り込めません。終わったあと、手で読み込んでください。')
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description='手元にあるファイルから、Linkex JD2 Manager に読み込ませる「ダウンロード済みの記録」を作ります。ファイルは読むだけです。'
    )
    parser.add_argument('folders', nargs='*', help='調べるフォルダ（いくつでも。中のフォルダも調べます）。省くと、選ぶ窓を出します')
    parser.add_argument('--out', type=Path, help='書き出す先（省くと「ダウンロード」フォルダ）')
    parser.add_argument('--cache', type=Path, default=default_cache(), help='前に読んだ分の覚え書きの場所')
    args = parser.parse_args(argv)

    interactive = not args.folders
    extension = None
    if interactive:
        settings_path = args.cache.with_name('settings.json')
        settings = load_settings(settings_path)
        try:
            args.folders = choose_folders(settings)
            # 聞くことは初めに済ませ、あとは待つだけにする
            if args.folders and not args.out:
                extension = find_extension(settings)
        except (KeyboardInterrupt, EOFError):
            args.folders = []
        if not args.folders:
            print('フォルダを選ばなかったので、何もしていません。', file=sys.stderr)
            return 2
        save_settings(settings_path, {'folders': args.folders, 'extension': str(extension) if extension else settings.get('extension')})

    missing = [i for i, f in enumerate(args.folders, 1) if not os.path.isdir(long_path(f))]
    if missing:
        print(f'{"・".join(map(str, missing))} 番目のフォルダが見つかりません。つながっているか、書き方を確かめてください。', file=sys.stderr)
        return 2
    out = args.out or Path.home() / 'Downloads' / f'linkex-owned-{time.strftime("%Y%m%d-%H%M%S")}.json'

    shown = 0.0

    def progress(c: Counter) -> None:
        nonlocal shown
        if time.monotonic() - shown > 1:
            shown = time.monotonic()
            print(f'\r{c["files"]:,}件（読んだ量 {c["read_bytes"] / 1e9:,.1f}GB）', end='', file=sys.stderr, flush=True)

    cache = Cache(args.cache)
    try:
        records, c = collect(without_nested([long_path(f) for f in args.folders]), cache, progress)
    except KeyboardInterrupt:
        print('\n止めました。もう一度動かすと、続きから読みます。', file=sys.stderr)
        return 130
    finally:
        cache.close()
    print(file=sys.stderr)

    print(f'調べたファイル: {c["files"]:,}件（新しく読んだ {c["read"]:,}件・前に読んだ {c["cached"]:,}件）')
    for key, text in (
        ('file_error', '読めなかったファイル'),
        ('folder_error', '開けなかったフォルダ'),
        ('cloud', 'クラウドにだけあるので飛ばしたファイル'),
        ('partial', '落としている途中なので飛ばしたファイル'),
        ('link', '飛ばしたリンク'),
    ):
        if c[key]:
            print(f'{text}: {c[key]:,}件')
    if not records:
        print('記録にできるファイルがありませんでした。何も書き出していません。', file=sys.stderr)
        return 1
    now_ms = int(time.time() * 1000)
    print(f'記録: {len(records):,}件（同じ中身は 1 件にまとめています）')
    if extension:
        # 調べている間に、版が上がっていることもある
        if (extension_version(extension) or ()) >= AUTO_IMPORT_SINCE:
            deliver(extension, records, now_ms)
            print('Linkex JD2 Manager に渡しました。Edge を開いていれば 1 分ほどで取り込まれ、通知が出ます。')
            return 0
        print('Linkex JD2 Manager が古いので、自動では取り込めません（2.20.0 から）。')
    write_export(out, records, now_ms)
    print(out)
    if interactive:
        print('このファイルを、専用ページの設定の「ダウンロード済みの記録」の「読み込む」で選んでください。')
        if os.name == 'nt':
            subprocess.Popen(f'explorer /select,"{out.resolve()}"')
    return 0


if __name__ == '__main__':
    sys.exit(main())
