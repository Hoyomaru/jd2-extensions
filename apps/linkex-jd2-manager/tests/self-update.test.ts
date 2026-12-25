// 拡張機能のフォルダが新しい版に入れ替わったら自分を読み込み直す決まり（2つの拡張機能で共通の packages/jd2-common/src/self-update.ts）のテスト
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { createSelfUpdate, manifestFiles, SETTLE_MS } from '../../../packages/jd2-common/src/self-update.ts';
import type { SelfUpdateRecord } from '../../../packages/jd2-common/src/self-update.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** フォルダの中身・記録・作業中かを持つ作り物。check を呼んで、待ち時間が過ぎるまで進める */
function world() {
  const w = {
    loaded: '1.0.0',
    files: {} as Record<string, string>,
    busy: false,
    record: undefined as SelfUpdateRecord | undefined,
    notices: [] as string[],
    reloads: [] as string[],
    put(version: string) {
      const manifest = { version, background: { service_worker: 'bg.js' }, content_scripts: [{ js: ['page.js'] }] };
      w.files = { 'manifest.json': JSON.stringify(manifest), 'bg.js': '', 'page.js': '' };
    },
    async check() {
      const done = run();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await done;
    },
  };
  const run = createSelfUpdate({
    loaded: () => w.loaded,
    read: async (path) => w.files[path] ?? null,
    busy: async () => w.busy,
    load: async () => w.record,
    save: async (r) => {
      w.record = r;
    },
    notice: async (v) => void w.notices.push(v),
    reload: async (v) => void w.reloads.push(v),
  });
  w.put('1.0.0');
  return { w, run };
}

test('同じ版なら何もしない。新しい版に入れ替わっていたら、間をおいて確かめ直してから読み込み直す', async () => {
  const { w, run } = world();
  await w.check();
  assert.deepEqual([w.reloads, w.record], [[], undefined]);

  w.put('1.1.0');
  const done = run();
  await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
  assert.deepEqual(w.reloads, []);
  await vi.advanceTimersByTimeAsync(1);
  await done;
  assert.deepEqual(w.reloads, ['1.1.0']);
});

test('入れ替えの途中（manifest が無い・読めない・ファイルが足りない・版がまた変わった）では読み込み直さない', async () => {
  const { w, run } = world();
  for (const text of [undefined, '{"version": "1.', '{}']) {
    if (text === undefined) delete w.files['manifest.json'];
    else w.files['manifest.json'] = text;
    await w.check();
  }
  assert.deepEqual(w.reloads, []);

  w.put('1.1.0');
  delete w.files['page.js'];
  await w.check();
  assert.deepEqual(w.reloads, []);

  w.put('1.1.0');
  const done = run();
  await vi.advanceTimersByTimeAsync(SETTLE_MS / 2);
  w.put('1.0.0'); // 入れ替えに失敗して、前の版に戻した
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  await done;
  assert.deepEqual(w.reloads, []);

  w.put('1.1.0');
  await w.check();
  assert.deepEqual(w.reloads, ['1.1.0']);
});

test('作業中なら待ち、2回続けて待ったときに1回だけ知らせる。終わったら読み込み直す', async () => {
  const { w } = world();
  w.put('1.1.0');
  w.busy = true;
  await w.check();
  assert.deepEqual(w.notices, []);
  for (let i = 0; i < 4; i++) await w.check();
  assert.deepEqual([w.notices, w.reloads], [['1.1.0'], []]);
  w.busy = false;
  await w.check();
  assert.deepEqual(w.reloads, ['1.1.0']);
});

test('読み込み直しても版が変わらなければ、同じ版へは繰り返さない。別の版が入ったらまた試す', async () => {
  const { w } = world();
  w.put('1.1.0');
  for (let i = 0; i < 3; i++) await w.check();
  assert.deepEqual(w.reloads, ['1.1.0']);
  w.put('1.2.0');
  await w.check();
  assert.deepEqual(w.reloads, ['1.1.0', '1.2.0']);
});

test('確かめている間にもう一度呼ばれても、二重には動かない', async () => {
  const { w, run } = world();
  w.put('1.1.0');
  const both = Promise.all([run(), run()]);
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  await both;
  assert.deepEqual(w.reloads, ['1.1.0']);
});

test('manifestFiles: manifest に書いてあるファイルを、重ならないように集める', () => {
  assert.deepEqual(
    manifestFiles({
      icons: { 16: 'a.png', 32: 'a.png' },
      background: { service_worker: 'bg.js' },
      action: { default_popup: 'popup.html' },
      options_ui: { page: 'options.html' },
      content_scripts: [{ js: ['x.js'], css: ['x.css'] }, { js: ['x.js', 'y.js'] }],
    }),
    ['bg.js', 'popup.html', 'options.html', 'a.png', 'x.js', 'x.css', 'y.js'],
  );
  assert.deepEqual(manifestFiles({}), []);
});
