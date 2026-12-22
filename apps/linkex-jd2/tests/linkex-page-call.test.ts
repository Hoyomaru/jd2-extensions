import assert from 'node:assert/strict';
import { beforeEach, test, vi } from 'vitest';
import { installLinkexPage } from '../src/content/linkex-page.ts';

/** 1つのタブ。読み込み直すと documentId が変わり、window の中身は消える */
let doc: { id: string; window: any };
let log: string[];
/** executeScript を受けた直後（動かす前）に割り込む */
let before: (step: string) => void;

const reload = () => {
  doc = { id: `doc-${Number(doc.id.split('-')[1]) + 1}`, window: newWindow() };
};
/** 共有の途中経過だけを持つページ（walkProgress を呼んで、どのページで動いたかを見る） */
const newWindow = () => ({ __linkexJd2WalkProgress: { t: { files: 1, bytes: 2, folders: 3 } } });
const PROGRESS = { value: { files: 1, bytes: 2, folders: 3, waitSec: 0 } };

beforeEach(() => {
  doc = { id: 'doc-1', window: newWindow() };
  log = [];
  before = () => {};
  const g = globalThis as any;
  g.chrome = {
    scripting: {
      executeScript: async (inj: any) => {
        const step = inj.files ? `入れる:${inj.files}` : `呼ぶ:${inj.args[1]}`;
        log.push(step);
        before(step);
        const ids = inj.target.documentIds;
        if (ids && !ids.includes(doc.id)) throw new Error(`No document with id ${ids}`);
        assert.equal(inj.world, 'MAIN');
        const documentId = doc.id;
        g.window = doc.window;
        if (inj.files) installLinkexPage();
        // 本物と同じく、引数と結果は写しになる
        const result = inj.files ? null : await inj.func(...structuredClone(inj.args));
        return [{ frameId: 0, documentId, result }];
      },
    },
  };
});

/** Service Worker が起動し直したのと同じ（印が変わる） */
const startWorker = async () => {
  vi.resetModules();
  return (await import('../src/background/linkex-page-call.ts')).callLinkexPage;
};

test('初めてのページには関数を入れてから呼び、2回目からは呼ぶだけ', async () => {
  const call = await startWorker();
  assert.deepEqual(await call(1, 'walkProgress', ['t', []]), PROGRESS);
  assert.deepEqual(log, ['呼ぶ:walkProgress', '入れる:linkex-page.js', '呼ぶ:walkProgress']);
  log = [];
  assert.deepEqual(await call(1, 'walkProgress', ['t', []]), PROGRESS);
  assert.deepEqual(log, ['呼ぶ:walkProgress']);
});

test('結果が null でも、返事がなかったのとは分ける', async () => {
  const call = await startWorker();
  assert.deepEqual(await call(1, 'walkProgress', ['ほかの共有', []]), { value: null });
});

test('前の Service Worker が入れた関数は使わず、入れ直す', async () => {
  await (await startWorker())(1, 'walkProgress', ['t', []]);
  doc.window.__linkexJd2Page.functions = { walkProgress: () => '前の版' };
  log = [];
  const call = await startWorker();
  assert.deepEqual(await call(1, 'walkProgress', ['t', []]), PROGRESS);
  assert.deepEqual(log, ['呼ぶ:walkProgress', '入れる:linkex-page.js', '呼ぶ:walkProgress']);
});

test('同時に呼んでも、どちらも結果が返る', async () => {
  const call = await startWorker();
  assert.deepEqual(await Promise.all([call(1, 'walkProgress', ['t', []]), call(1, 'walkProgress', ['t', []])]), [
    PROGRESS,
    PROGRESS,
  ]);
});

test('途中でページが読み込み直されたら、新しいページでは動かさない', async () => {
  for (const at of ['入れる:linkex-page.js', '呼ぶ:cancelWalk']) {
    const call = await startWorker();
    log = [];
    before = (step) => {
      if (step === at && log.length > 1) reload();
    };
    await assert.rejects(call(1, 'cancelWalk', ['t', []]), /No document with id/);
    assert.equal('__linkexJd2WalkCancel' in doc.window, false, at);
  }
});

test('呼んだ側があきらめた後は、まだ送っていない頼みを送らない', async () => {
  const call = await startWorker();
  const giveUp = new AbortController();
  before = (step) => {
    if (step.startsWith('入れる')) giveUp.abort();
  };
  await assert.rejects(call(1, 'cancelWalk', ['t', []], giveUp.signal), { name: 'AbortError' });
  assert.deepEqual(log, ['呼ぶ:cancelWalk', '入れる:linkex-page.js']);
  assert.equal('__linkexJd2WalkCancel' in doc.window, false);
});
