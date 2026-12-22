// 共有ページのタブの整理（src/background/share-tabs.ts と src/shared/closed-tabs.ts）
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { countShareTabs, normalizeClosedTabs, tabShareToken } from '../src/shared/closed-tabs.ts';

const settings = { closeDuplicateTabs: true, closeTabAfterAdd: true };
vi.mock('../src/background/settings-store', () => ({ loadSettings: async () => settings }));
vi.mock('../src/background/store', () => ({
  // 失敗したら、テストも失敗にする（待たない約束の失敗は Vitest が拾う）
  inBackground: (_what: string, p: Promise<unknown>) => void p,
}));

const SHARE = 'https://www.linkex.io/f/abc123';
interface Tab {
  id: number;
  windowId: number;
  url: string;
  pendingUrl?: string;
  title: string;
  pinned: boolean;
  active: boolean;
}
const tab = (id: number, url: string, extra: Partial<Tab> = {}): Tab => ({
  id,
  windowId: 1,
  url,
  title: `共有 ${id}`,
  pinned: false,
  active: false,
  ...extra,
});

let tabs: Tab[];
let local: Record<string, any>;
let focused: number;
let onUpdated: (id: number, info: { url?: string }) => void;
const realChrome = (globalThis as any).chrome;
const ids = () => tabs.map((t) => t.id);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  Object.assign(settings, { closeDuplicateTabs: true, closeTabAfterAdd: true });
  tabs = [];
  local = {};
  focused = 1;
  const find = (id: number) => {
    const t = tabs.find((x) => x.id === id);
    if (!t) throw new Error(`No tab with id: ${id}`);
    return t;
  };
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: structuredClone(local[key]) }),
        set: async (items: object) => void Object.assign(local, structuredClone(items)),
        remove: async (key: string) => void delete local[key],
      },
    },
    windows: {
      getLastFocused: async () => ({ id: focused }),
      update: async (id: number) => {
        focused = id;
      },
    },
    tabs: {
      onUpdated: {
        addListener: (fn: typeof onUpdated) => {
          onUpdated = fn;
        },
      },
      get: async (id: number) => ({ ...find(id) }),
      query: async () => tabs.map((t) => ({ ...t })),
      update: async (id: number, patch: Partial<Tab>) => ({ ...Object.assign(find(id), patch) }),
      create: async ({ url }: { url: string }) => {
        tabs.push(tab(100, url));
      },
      remove: async (id: number) => {
        find(id);
        tabs = tabs.filter((t) => t.id !== id);
      },
    },
  };
});
afterEach(() => {
  vi.useRealTimers();
  (globalThis as any).chrome = realChrome;
});
const load = () => import('../src/background/share-tabs.ts');

test('共有ページのタブだけを見分ける（ドライブ・ほかのサイト・URL の分からないタブは対象外）', () => {
  const token = (url?: string, pendingUrl?: string) => tabShareToken({ pinned: false, url, pendingUrl });
  assert.equal(token(SHARE), 'abc123');
  assert.equal(token('https://l2e.click/d/abc123'), 'abc123');
  assert.equal(token('https://example.com/', SHARE), 'abc123');
  for (const url of ['https://www.linkex.io/drive/all', 'https://example.com/f/abc123', 'newtab', '', undefined])
    assert.equal(token(url), null, String(url));
});

test('重複を閉じる：同じ共有は最初のタブだけ残し、ピン留め・ほかの共有・ドライブは閉じない。記録に残す', async () => {
  tabs = [
    tab(1, SHARE),
    tab(2, 'https://l2e.click/d/abc123'),
    tab(3, 'https://www.linkex.io/f/other1'),
    tab(4, 'https://www.linkex.io/drive/all', { pinned: true }),
    tab(5, 'https://www.linkex.io/drive/all'),
  ];
  assert.deepEqual(countShareTabs(tabs), { total: 3, duplicates: 1 });
  assert.equal(await (await load()).tidyShareTabs(), 1);
  assert.deepEqual(ids(), [1, 3, 4, 5]);
  assert.deepEqual(
    local.closedTabs.map((e: any) => ({ ...e, at: 0 })),
    [{ url: 'https://l2e.click/d/abc123', token: 'abc123', title: '共有 2', reason: 'duplicate', at: 0 }],
  );
});

test('重複を閉じる：見ていたタブを閉じるときは残すタブへ移る。後ろのウィンドウなら、見ているウィンドウは変えない', async () => {
  const { tidyShareTabs } = await load();
  tabs = [tab(1, SHARE), tab(2, SHARE, { active: true })];
  await tidyShareTabs();
  assert.equal(tabs[0].active, true);

  focused = 3;
  tabs = [tab(1, SHARE), tab(2, SHARE, { active: true, windowId: 2 })];
  await tidyShareTabs();
  assert.deepEqual([ids(), tabs[0].active, focused], [[1], false, 3]);
});

test('自動の整理：共有ページを開いたら少し後に閉じる。設定がオフなら閉じない', async () => {
  (await load()).watchShareTabs();
  tabs = [tab(1, SHARE), tab(2, SHARE)];
  settings.closeDuplicateTabs = false;
  onUpdated(2, { url: SHARE });
  await vi.advanceTimersByTimeAsync(1000);
  assert.deepEqual(ids(), [1, 2]);
  settings.closeDuplicateTabs = true;
  onUpdated(2, { url: SHARE });
  await vi.advanceTimersByTimeAsync(1000);
  assert.deepEqual(ids(), [1]);
});

test('追加し終えたタブ：少し後に閉じる。設定がオフ・ピン留め・別の共有なら閉じない', async () => {
  const { closeAddedTab } = await load();
  tabs = [tab(1, SHARE), tab(2, SHARE, { pinned: true })];
  settings.closeTabAfterAdd = false;
  assert.equal(await closeAddedTab(1, 'abc123'), false);
  settings.closeTabAfterAdd = true;
  assert.equal(await closeAddedTab(2, 'abc123'), false);
  assert.equal(await closeAddedTab(1, 'other1'), false);
  assert.equal(await closeAddedTab(undefined, 'abc123'), false);
  assert.equal(await closeAddedTab(1, 'abc123'), true);
  assert.deepEqual(ids(), [1, 2]);
  await vi.advanceTimersByTimeAsync(2000);
  assert.deepEqual(ids(), [2]);
  assert.equal(local.closedTabs[0].reason, 'added');
});

test('追加し終えたタブ：待つ間に別のページへ移ったら閉じない', async () => {
  tabs = [tab(1, SHARE)];
  assert.equal(await (await load()).closeAddedTab(1, 'abc123'), true);
  tabs[0].pendingUrl = 'https://example.com/';
  await vi.advanceTimersByTimeAsync(2000);
  assert.deepEqual(ids(), [1]);
});

test('開き直す：同じ共有が開いていればそこへ移り、なければ開く。開いたら記録から外す', async () => {
  const { reopenClosedTab, clearClosedTabs } = await load();
  const at = Date.now();
  const entry = (n: number) => ({ url: SHARE, token: 'abc123', title: '', reason: 'duplicate', at: at - n });
  local.closedTabs = [entry(0), entry(1), entry(2)];
  tabs = [tab(1, SHARE)];
  await reopenClosedTab(SHARE, at);
  assert.deepEqual([ids(), tabs[0].active, local.closedTabs.length], [[1], true, 2]);
  tabs = [];
  await reopenClosedTab(SHARE, at - 1);
  assert.deepEqual([tabs.map((t) => t.url), local.closedTabs.length], [[SHARE], 1]);
  // 記録にない URL は開かない
  await reopenClosedTab('https://example.com/', at);
  assert.equal(tabs.length, 1);
  await clearClosedTabs();
  assert.equal(local.closedTabs, undefined);
});

test('記録：形の違うもの・7日を過ぎたものは読まず、500件までにする', () => {
  const now = 1_800_000_000_000;
  const e = { url: SHARE, token: 'abc123', title: '', reason: 'added', at: now };
  assert.deepEqual(normalizeClosedTabs(null, now), []);
  assert.deepEqual(
    normalizeClosedTabs([e, null, { ...e, reason: 'toString' }, { ...e, at: now - 8 * 86_400_000 }, { ...e, url: 1 }], now),
    [e],
  );
  assert.equal(normalizeClosedTabs(Array(600).fill(e), now).length, 500);
});
