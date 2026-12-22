import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import type { BridgeRequest } from '../src/background/linkex-bridge.ts';
import { isTransientLinkexFailure } from '../src/shared/linkex-transient.ts';

// 埋め込みは使えず、固定タブで呼ぶ場面だけを作る
vi.mock('../src/background/linkex-frame', () => ({ callViaFrame: async () => null, walkViaFrame: async () => null }));
vi.mock('../src/background/settings-store', () => ({ loadSettings: async () => ({ apiIntervalMs: 0, parallelItems: 3 }) }));
vi.mock('../src/background/store', () => ({ logLater: () => {} }));
vi.mock('../src/background/linkex-page-call', () => ({
  callLinkexPage: (_tab: number, _name: string, [req]: [BridgeRequest]) => send(req),
}));

const STUCK = '/stuck';
const LIST = '/v1/drive/file/list';
const COPY = '/v1/drive/file/copy';

/** ページに届いた頼み */
let sent: string[];
let reloads: number;
/** タブが読み込み直されたとき、返事を待っている頼みの切れ方 */
let cut: 'reject' | 'empty';
let onReload: (() => void)[];

/** 読み込み直すまでは誰にも返事をしない。読み込み直した後は、すぐ返事をする */
function send(req: BridgeRequest): Promise<unknown> {
  sent.push(req.path);
  if (reloads) return Promise.resolve({ value: { ok: true, data: req.path } });
  return new Promise((resolve, reject) => {
    if (req.path === STUCK) return;
    onReload.push(() => (cut === 'empty' ? resolve(null) : reject(new Error('The frame was removed.'))));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  sent = [];
  reloads = 0;
  onReload = [];
  const tab = { id: 1, url: 'https://www.linkex.io/drive/', status: 'complete', pinned: true };
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  (globalThis as any).chrome = {
    storage: { session: area, local: area },
    scripting: { executeScript: async () => [{ result: undefined }] },
    tabs: {
      get: async () => tab,
      query: async () => [tab],
      update: async () => tab,
      reload: async () => {
        reloads++;
        for (const f of onReload.splice(0)) f();
      },
    },
  };
});
afterEach(() => {
  vi.useRealTimers();
});

/** 返事のない1件が時間切れでタブを読み込み直し、その途中で path の頼みが切れる場面 */
async function cutByOther(method: 'get' | 'post', path: string) {
  const { callLinkex } = await import('../src/background/linkex-tab.ts');
  const other = callLinkex({ method: 'get', path: STUCK } as BridgeRequest);
  await vi.advanceTimersByTimeAsync(5_000);
  const result = callLinkex({ method, path } as BridgeRequest);
  await vi.advanceTimersByTimeAsync(30_000);
  assert.equal((await other).ok, true);
  assert.equal(reloads, 1);
  return result;
}

for (const how of ['reject', 'empty'] as const) {
  const name = how === 'reject' ? '命令の失敗' : '空の返事';

  test(`ほかの件がタブを読み込み直して保存が切れたら（${name}）、送り直さず一時的な失敗にする`, async () => {
    cut = how;
    const result = await cutByOther('post', COPY);
    assert.equal(sent.filter((p) => p === COPY).length, 1);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(isTransientLinkexFailure(result), true);
  });

  test(`ほかの件がタブを読み込み直して読み取りが切れたら（${name}）、送り直す`, async () => {
    cut = how;
    const result = await cutByOther('get', LIST);
    assert.equal(sent.filter((p) => p === LIST).length, 2);
    assert.equal(result.ok, true);
  });
}
