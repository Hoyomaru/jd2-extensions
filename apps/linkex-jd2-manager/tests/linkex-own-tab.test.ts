import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import type { BridgeRequest } from '../src/background/linkex-bridge.ts';

// 埋め込みは使えず、固定タブで呼ぶ場面だけを作る
vi.mock('../src/background/linkex-frame', () => ({ callViaFrame: async () => null, walkViaFrame: async () => null }));
vi.mock('../src/background/settings-store', () => ({ loadSettings: async () => ({ apiIntervalMs: 0, parallelItems: 3 }) }));
vi.mock('../src/background/store', () => ({ logLater: () => {} }));
vi.mock('../src/background/linkex-page-call', () => ({
  callLinkexPage: async (tab: number) => ({ value: { ok: true, data: tab } }),
}));

const DRIVE = 'https://www.linkex.io/drive/all';
const LOGIN = 'https://www.linkex.io/login';
const SHARE = 'https://www.linkex.io/f/abc123';
const SHARE_D = 'https://www.linkex.io/d/abc123?s=xyz';

interface Tab {
  id: number;
  url: string;
  status: string;
  pinned: boolean;
  active: boolean;
}
let tabs: Tab[];
let session: Record<string, unknown>;
const tab = (id: number, url: string, extra: Partial<Tab> = {}): Tab => ({
  id,
  url,
  status: 'complete',
  pinned: true,
  active: false,
  ...extra,
});
const realChrome = (globalThis as any).chrome;

beforeEach(() => {
  vi.resetModules();
  tabs = [];
  session = {};
  const find = (id: number) => {
    const t = tabs.find((x) => x.id === id);
    if (!t) throw new Error(`No tab with id: ${id}`);
    return t;
  };
  (globalThis as any).chrome = {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: session[key] }),
        set: async (items: object) => void Object.assign(session, items),
        remove: async (keys: string | string[]) => {
          for (const k of [keys].flat()) delete session[k];
        },
      },
    },
    tabs: {
      get: async (id: number) => ({ ...find(id) }),
      query: async () => tabs.filter((t) => t.url.startsWith('https://www.linkex.io/drive/')),
      update: async (id: number, patch: Partial<Tab>) => ({ ...Object.assign(find(id), patch) }),
      create: async (o: { url: string; pinned: boolean; active: boolean }) => {
        const t = tab(100 + tabs.length, o.url, { pinned: o.pinned, active: o.active });
        tabs.push(t);
        return { ...t };
      },
      remove: async (id: number) => {
        tabs = tabs.filter((t) => t.id !== id);
      },
    },
  };
});
afterEach(() => {
  (globalThis as any).chrome = realChrome;
});

/** API を1回呼び、使ったタブの ID を返す */
async function callTab(): Promise<unknown> {
  const { callLinkex } = await import('../src/background/linkex-tab.ts');
  const res = await callLinkex({ method: 'get', path: '/x' } as BridgeRequest);
  return res.ok ? res.data : null;
}
const close = async () => (await import('../src/background/linkex-tab.ts')).closeOwnLinkexTab();
const urlOf = (id: number) => tabs.find((t) => t.id === id)?.url;

test('前に借りた利用者のタブがドライブから移っていたら、戻さずに、新しい固定タブを開く', async () => {
  for (const url of [SHARE, SHARE_D, LOGIN]) {
    vi.resetModules();
    tabs = [tab(1, url, { pinned: false })];
    session = { linkexTabId: 1 };
    assert.equal(await callTab(), 101);
    assert.equal(urlOf(1), url);
  }
});

test('自分で開いた固定タブがログイン画面にいるときは、新しいタブを増やさずにドライブへ戻す', async () => {
  tabs = [tab(1, LOGIN)];
  session = { linkexTabId: 1, linkexOwnedTabId: 1 };
  assert.equal(await callTab(), 1);
  assert.equal(urlOf(1), DRIVE);
});

test('自分で開いたタブでも、利用者が使い始めたもの（ピン留めを外した・共有ページを開いた）は動かさない', async () => {
  for (const used of [tab(1, LOGIN, { pinned: false }), tab(1, SHARE), tab(1, SHARE_D)]) {
    vi.resetModules();
    const { url } = used;
    tabs = [used];
    session = { linkexTabId: 1, linkexOwnedTabId: 1 };
    assert.equal(await callTab(), 101);
    assert.equal(urlOf(1), url);
  }
});

test('終わったら、自分で開いた固定タブを閉じる', async () => {
  tabs = [tab(1, DRIVE), tab(2, DRIVE, { pinned: false })];
  session = { linkexTabId: 1, linkexOwnedTabId: 1 };
  assert.equal(await close(), true);
  assert.deepEqual(
    tabs.map((t) => t.id),
    [2],
  );
  assert.deepEqual(session, {});
});

test('終わっても、利用者が使い始めたタブ（ピン留めを外した・共有ページを開いた）は閉じず、自分のものとして扱わない', async () => {
  for (const used of [tab(1, DRIVE, { pinned: false }), tab(1, SHARE), tab(1, SHARE_D)]) {
    vi.resetModules();
    tabs = [used];
    session = { linkexTabId: 1, linkexOwnedTabId: 1 };
    assert.equal(await close(), false);
    assert.equal(tabs.length, 1);
    assert.equal(session.linkexOwnedTabId, undefined);
  }
});
