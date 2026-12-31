import contextlib
import hashlib
import io
import json
import os
import re
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest import mock

import owned


class OwnedTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.lib = self.base / 'lib'
        self.lib.mkdir()

    def run_main(self, *folders):
        out = self.base / 'out.json'
        text = io.StringIO()
        with contextlib.redirect_stdout(text), contextlib.redirect_stderr(text):
            code = owned.main([*map(str, folders or (self.lib,)), '--out', str(out), '--cache', str(self.base / 'c' / 'cache.db')])
        return code, text.getvalue(), json.loads(out.read_text(encoding='utf-8')) if out.exists() else None

    def test_hash_uses_only_first_10mib(self):
        n = owned.HEAD_BYTES
        for size in (1, n - 1, n, n + 1, n + 5000):
            data = (b'0123456789abcdef' * (size // 16 + 1))[:size]
            p = self.lib / 'a.bin'
            p.write_bytes(data)
            self.assertEqual(owned.content_hash(str(p))[0], f'{hashlib.md5(data[:n]).hexdigest()}_{size}')

    def test_export_has_no_names(self):
        (self.lib / 'ひみつ').mkdir()
        (self.lib / 'ひみつ' / 'なまえ.mp4').write_bytes(b'abc')
        (self.lib / 'copy.mp4').write_bytes(b'abc')
        code, text, data = self.run_main()
        self.assertEqual(code, 0)
        self.assertEqual(data['kind'], owned.EXPORT_KIND)
        self.assertEqual(list(data['hashes']), [f'{hashlib.md5(b"abc").hexdigest()}_3'])
        dumped = text + json.dumps(data, ensure_ascii=False)
        cache = (self.base / 'c' / 'cache.db').read_bytes()
        for word in ('ひみつ', 'なまえ', 'copy'):
            self.assertNotIn(word, dumped)
            self.assertNotIn(word.encode(), cache)

    def test_kind_matches_extension(self):
        src = Path(__file__).parents[2] / 'apps/linkex-jd2-manager/src/shared/records-io.ts'
        kind = re.search(r"EXPORT_KIND = '([^']+)'", src.read_text(encoding='utf-8'))[1]
        self.assertEqual(owned.EXPORT_KIND, kind)

    def test_second_run_reads_only_changes(self):
        a, b = self.lib / 'a.mp4', self.lib / 'b.mp4'
        a.write_bytes(b'aaa')
        b.write_bytes(b'bbb')
        self.run_main()
        b.write_bytes(b'changed')
        with mock.patch.object(owned, 'content_hash', wraps=owned.content_hash) as read:
            _, _, data = self.run_main()
        self.assertEqual(read.call_count, 1)
        self.assertEqual(set(data['hashes']), {f'{hashlib.md5(x).hexdigest()}_{len(x)}' for x in (b'aaa', b'changed')})

    def test_skips_partial_and_empty(self):
        (self.lib / 'a.mp4.part').write_bytes(b'x')
        (self.lib / 'b.mp4').write_bytes(b'')
        code, _, data = self.run_main()
        self.assertEqual((code, data), (1, None))

    def test_unreadable_file_does_not_stop(self):
        (self.lib / 'a.mp4').write_bytes(b'a')
        (self.lib / 'b.mp4').write_bytes(b'b')
        real = owned.content_hash

        def fail(path):
            if path.endswith('a.mp4'):
                raise PermissionError
            return real(path)

        with mock.patch.object(owned, 'content_hash', fail):
            code, text, data = self.run_main()
        self.assertEqual((code, len(data['hashes'])), (0, 1))
        self.assertIn('読めなかったファイル: 1件', text)
        self.assertNotIn('a.mp4', text)

    def test_missing_folder_writes_nothing(self):
        (self.lib / 'a.mp4').write_bytes(b'a')
        code, text, data = self.run_main(self.lib, self.base / 'nai')
        self.assertEqual((code, data), (2, None))
        self.assertNotIn('nai', text)

    def test_stop_keeps_what_was_read(self):
        for n in 'abc':
            (self.lib / f'{n}.mp4').write_bytes(n.encode())
        real = owned.content_hash

        def stop(path):
            if path.endswith('c.mp4'):
                raise KeyboardInterrupt
            return real(path)

        with mock.patch.object(owned, 'content_hash', stop):
            code, _, data = self.run_main()
        self.assertEqual((code, data), (130, None))
        _, text, data = self.run_main()
        self.assertEqual(len(data['hashes']), 3)
        self.assertIn('新しく読んだ 1件・前に読んだ 2件', text)

    def test_nested_folders_are_read_once(self):
        sub = self.lib / 'sub'
        sub.mkdir()
        (sub / 'a.mp4').write_bytes(b'a')
        _, text, _ = self.run_main(self.lib, sub, self.lib)
        self.assertIn('調べたファイル: 1件', text)
        self.assertEqual(len(owned.without_nested([str(self.lib), str(self.lib) + '2'])), 2)

    def test_long_path(self):
        deep = owned.long_path(str(self.lib))
        for _ in range(8):
            deep = os.path.join(deep, 'f' * 50)
            os.mkdir(deep)
        p = os.path.join(deep, 'a.mp4')
        with open(p, 'wb') as f:
            f.write(b'a')
        self.assertIn('調べたファイル: 1件', self.run_main()[1])

    def make_extension(self, version='2.20.0', name=owned.EXTENSION_NAME):
        folder = self.base / 'apps' / 'linkex-jd2-manager'
        folder.mkdir(parents=True, exist_ok=True)
        (folder / 'manifest.json').write_text(json.dumps({'name': name, 'version': version}), encoding='utf-8')
        return folder

    @contextlib.contextmanager
    def double_click(self, answers=(), extension=''):
        """start.cmd から動かしたときと同じく、フォルダを渡さずに動かす"""
        (self.lib / 'a.mp4').write_bytes(b'a')
        text = io.StringIO()
        with (
            contextlib.redirect_stdout(text),
            contextlib.redirect_stderr(text),
            mock.patch.object(owned, 'HERE', self.base / 'apps' / 'linkex-owned'),
            mock.patch.object(owned.Path, 'home', return_value=self.base),
            mock.patch.object(owned.subprocess, 'Popen'),
            mock.patch.object(owned, 'pick_folders', return_value=[str(self.lib)]) as folders,
            mock.patch.object(owned, 'pick_extension', return_value=str(extension)) as ext,
            mock.patch('builtins.input', side_effect=list(answers)),
        ):
            yield lambda: owned.main(['--cache', str(self.base / 'c' / 'cache.db')]), folders, ext, text

    def test_delivers_to_extension_next_door(self):
        folder = self.make_extension()
        with self.double_click(['', '1']) as (run, folders, ext, _):
            self.assertEqual([run(), run(), run()], [0, 0, 0])
        self.assertEqual((folders.call_count, ext.call_count), (2, 0))  # 初めてと、選び直したとき
        data = json.loads((folder / 'owned-data.json').read_text(encoding='utf-8'))
        mark = json.loads((folder / 'owned.json').read_text(encoding='utf-8'))
        self.assertEqual(mark, {'exportedAt': data['exportedAt']})
        self.assertEqual(len(data['hashes']), 1)
        self.assertFalse((self.base / 'Downloads').exists())

    def test_asks_for_extension_only_once(self):
        folder = self.make_extension()
        moved = folder.rename(self.base / 'elsewhere')
        with self.double_click([''], extension=moved) as (run, _, ext, _text):
            self.assertEqual([run(), run()], [0, 0])
        self.assertEqual(ext.call_count, 1)
        self.assertTrue((moved / 'owned.json').exists())

    def test_old_or_wrong_extension_falls_back_to_file(self):
        for version, name in (('2.19.1', owned.EXTENSION_NAME), ('9.0.0', 'ほかの拡張機能')):
            folder = self.make_extension(version, name)
            with self.subTest(version), self.double_click(['1'], extension=folder) as (run, _, _ext, text):
                self.assertEqual(run(), 0)
                self.assertIn('「読み込む」で選んでください', text.getvalue())
            self.assertFalse((folder / 'owned.json').exists())
        self.assertTrue(list((self.base / 'Downloads').glob('linkex-owned-*.json')))

    def test_cancel_keeps_settings(self):
        self.make_extension()
        with self.double_click(['1']) as (run, folders, _, _text):
            run()
            folders.return_value = []
            self.assertEqual(run(), 2)
        self.assertEqual(owned.load_settings(self.base / 'c' / 'settings.json')['folders'], [str(self.lib)])

    def test_names_match_extension(self):
        app = Path(__file__).parents[2] / 'apps/linkex-jd2-manager'
        self.assertIn(owned.EXTENSION_NAME, (app / 'wxt.config.ts').read_text(encoding='utf-8'))
        src = (app / 'src/background/owned-files.ts').read_text(encoding='utf-8')
        self.assertIn("'owned.json'", src)
        self.assertIn("'owned-data.json'", src)

    def test_picks_from_several_places(self):
        with (
            mock.patch.object(owned, 'dialogs', return_value=contextlib.nullcontext(None)),
            mock.patch.object(owned, 'ask_folders', side_effect=[['a', 'b'], ['b', 'c'], []]) as ask,
            mock.patch.dict('sys.modules', {'tkinter': mock.MagicMock(), 'tkinter.messagebox': mock.MagicMock()}),
        ):
            self.assertEqual(owned.pick_folders(), ['a', 'b', 'c'])
        self.assertEqual(ask.call_count, 3)

    def test_links_are_not_followed(self):
        other = self.base / 'other'
        other.mkdir()
        (other / 'a.mp4').write_bytes(b'a')
        try:
            if os.name == 'nt':
                import _winapi
                _winapi.CreateJunction(str(other), str(self.lib / 'link'))
            else:
                os.symlink(other, self.lib / 'link')
        except OSError:
            self.skipTest('リンクを作れません')
        counts = Counter()
        self.assertEqual(list(owned.find_files(owned.long_path(str(self.lib)), counts)), [])
        self.assertEqual(counts['link'], 1)


if __name__ == '__main__':
    unittest.main()
