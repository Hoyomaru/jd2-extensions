import assert from 'node:assert/strict';
import { test } from 'vitest';
import { exportConfig, parseConfig } from '../src/shared/config-io.ts';
import { DEFAULT_SETTINGS } from '../src/shared/settings.ts';
import { newWatch } from '../src/shared/share-watch.ts';

const settings = { ...DEFAULT_SETTINGS, maxDownloads: 8, downloadDir: 'D:\\dl', accountsDisabled: ['uid-secret'] };
const watch = newWatch(
  'T1',
  { shareName: '共有', files: [{ id: '1', name: 'a.mp4', size: 1, hash: null, folders: [] }] },
  'notify',
  100,
);

test('書き出したものを読み込むと、設定と見張り（基準も）が元に戻る。アカウントは入れない', () => {
  const text = exportConfig(settings, [watch], 1);
  assert.ok(!text.includes('uid-secret'));
  const parsed = parseConfig(text);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const { accountsDisabled: _, ...portable } = settings;
  assert.deepEqual(parsed.settings, portable);
  assert.deepEqual(parsed.watches, [watch]);
  assert.deepEqual(parsed.skipped, []);
});

test('ファイルに無い設定には触らず、知らない項目・範囲の外の値・ほかのPCの接続先はそのまま入れない', () => {
  const parsed = parseConfig(
    JSON.stringify({
      kind: 'linkex-jd2/config',
      settings: { maxDownloads: 999, jdUrl: 'http://192.168.0.2:3128', accountsDisabled: ['x'], nazo: 1 },
      watches: [{ token: 'A' }, { token: 'A' }, 'x'],
    }),
  );
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.settings, { maxDownloads: 16 });
  assert.deepEqual(
    parsed.watches.map((w) => w.token),
    ['A'],
  );
  assert.equal(parsed.skipped.length, 2);
});

test('形の違うファイルは、理由を添えて断る', () => {
  for (const text of ['x', '[]', 'null', '{"kind":"linkex-jd2/downloaded-hashes","hashes":{}}', '{"kind":"linkex-jd2/config"}']) {
    const parsed = parseConfig(text);
    assert.equal(parsed.ok, false, text);
  }
});
