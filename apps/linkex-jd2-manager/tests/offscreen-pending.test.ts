import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';

const MINUTE = 60_000;
const g = globalThis as any;
const saved = { document: g.document, window: g.window, chrome: g.chrome };

/** Service Worker から頼みを送る。返事は answers に入る */
let ask: (kind: string) => unknown[];
/** 埋め込みの中のページから、id の頼みに返事をする */
let reply: (id: number, result: unknown) => void;
/** 埋め込みに届いた頼みの ID（届いた順） */
let posted: number[];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 });
  vi.resetModules();
  posted = [];
  let onMessage: any;
  let onWindowMessage: any;
  // Linkex のページになっている iframe（出どころが違うので、場所は読めない）
  const contentWindow = {
    get location(): never {
      throw new Error('cross-origin');
    },
    postMessage: (m: { id: number }) => posted.push(m.id),
  };
  g.document = {
    createElement: () => ({ setAttribute() {}, remove() {}, contentWindow }),
    body: { append() {} },
  };
  g.window = { addEventListener: (_: string, fn: unknown) => (onWindowMessage = fn) };
  g.chrome = {
    runtime: {
      id: 'ext',
      getURL: (p: string) => `chrome-extension://ext/${p}`,
      onMessage: { addListener: (fn: unknown) => (onMessage = fn) },
    },
  };
  await import('../src/offscreen/offscreen.ts');
  ask = (kind) => {
    const answers: unknown[] = [];
    onMessage({ target: 'linkex-frame', body: { kind } }, { id: 'ext' }, (v: unknown) => answers.push(v));
    return answers;
  };
  reply = (id, result) =>
    onWindowMessage({ origin: 'https://www.linkex.io', source: contentWindow, data: { __linkexJd2: 'res', id, result } });
});

afterEach(() => {
  vi.useRealTimers();
  Object.assign(g, saved);
});

test('共有の読み取りは、5分を超えても返事を待ち、読み終えた結果を返す', () => {
  const walk = ask('walk');
  // 読んでいる間、途中経過を聞き続ける（新しい頼みのたびに、古い頼みを片付ける）
  for (const at of [4, 6, 29]) {
    vi.setSystemTime(at * MINUTE);
    ask('progress');
  }
  assert.deepEqual(walk, []);
  reply(posted[0], { ok: true, files: [] });
  assert.deepEqual(walk, [{ ok: true, files: [] }]);
});

test('返事が来ないまま残った頼みは、共有の読み取りも含めて、いつかは捨てる', () => {
  const walk = ask('walk');
  const call = ask('call');
  vi.setSystemTime(6 * MINUTE);
  ask('progress');
  assert.deepEqual([walk, call], [[], [undefined]]);
  vi.setSystemTime(32 * MINUTE);
  ask('progress');
  assert.deepEqual(walk, [undefined]);
});
