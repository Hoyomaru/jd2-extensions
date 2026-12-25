import assert from 'node:assert/strict';
import { test } from 'vitest';
import { diagText, jdLines, linkexLines, queueLines, settingsLine } from '../src/shared/diagnose.ts';
import { HELD_NOTE, type QueueItem } from '../src/shared/queue.ts';
import { DEFAULT_SETTINGS } from '../src/shared/settings.ts';

const info = { version: 48637, maxDownloads: 2, perHostEnabled: true, perHost: 1, chunks: 1, cleanup: 'NEVER' };
const item = (state: QueueItem['state'], extra: Partial<QueueItem> = {}) =>
  ({
    id: 'x',
    shareToken: 'himitsu-token',
    shareName: 'himitsu-share',
    name: 'himitsu.mp4',
    size: 1,
    state,
    ...extra,
  }) as QueueItem;

test('JD2：つながればビルドと設定を、つながらなければ理由を出す', () => {
  assert.deepEqual(
    jdLines({ info }).map((l) => l.state),
    ['ok'],
  );
  assert.deepEqual(
    jdLines({ info: { ...info, cleanup: 'CLEANUP_IMMEDIATELY' } }).map((l) => l.state),
    ['ok', 'warn'],
  );
  assert.deepEqual(jdLines({ error: 'つながりません' }), [{ label: 'JD2', state: 'ng', text: 'つながりません' }]);
});

test('Linkex：応答・ログインの様子を分けて出す', () => {
  const states = (...args: Parameters<typeof linkexLines>) => linkexLines(...args).map((l) => l.state);
  assert.deepEqual(states({ ms: 100 }, { count: 2, current: true }), ['ok', 'ok']);
  assert.deepEqual(states({ ms: 100, error: 'x' }, null), ['ng', 'warn']);
  assert.deepEqual(states({ ms: 100 }, { count: 0, current: false }), ['ok', 'ng']);
});

test('報告用の文に、名前・URL・保存先・アカウントを入れない', () => {
  const engine = { paused: false, status: 'running' as const, message: '処理中 1件（himitsu.mp4）', updatedAt: 0 };
  const items = [item('done'), item('error', { error: 'himitsu' }), item('downloading', { note: HELD_NOTE })];
  const settings = {
    ...DEFAULT_SETTINGS,
    downloadDir: 'D:\\himitsu',
    jdUrl: 'http://127.0.0.1:9999',
    accountsDisabled: ['himitsu-uid'],
    maxDownloads: 8,
  };
  const text = diagText([...queueLines(engine, items, { watched: 2, failing: 1 }), settingsLine(settings)], '版 1');
  assert.ok(!text.includes('himitsu') && !text.includes('9999'), text);
  assert.match(text, /3件（処理中 1・待ち 0・完了 1・省略 0・失敗 1）/);
  assert.match(text, /⚠ JD2で停止中：1件/);
  assert.match(text, /maxDownloads=8/);
  assert.match(text, /downloadDir=変更あり/);
});
