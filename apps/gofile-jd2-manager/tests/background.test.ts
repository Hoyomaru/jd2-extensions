// background（入り口 src/entrypoints/background.ts と、処理を分けた src/background/）のテスト。chrome API は tests/fake-chrome.ts の作り物で置き換えて動かす。
// 実行: npm test
import { test, beforeEach, vi } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeChrome, createFakeJd, sendMessage, type FakeTab } from './fake-chrome';
import { useSteppedClock } from './fake-clock';

const chrome = createFakeChrome();
// background は wxt/browser の browser を使う。読み込んだ時の globalThis.chrome を指すので、先に置く
(globalThis as { chrome?: unknown }).chrome = chrome;
// JD2 のローカル API も作り物にする（本物の fetch で手元の JD2 を呼ばないように）。既定はつながらない
const jd = createFakeJd();
// 拡張機能のフォルダのファイル（新しい版に入れ替わったかの確かめで読む）
const extensionFiles: Record<string, string> = {};
const EXTENSION_ORIGIN = chrome.runtime.getURL('');
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (!url.startsWith(EXTENSION_ORIGIN)) return jd.fetch(input, init);
  const text = extensionFiles[url.slice(EXTENSION_ORIGIN.length)];
  if (text === undefined) throw new TypeError('Failed to fetch');
  return new Response(text);
}) as typeof fetch;
const root = path.join(import.meta.dirname, '..');
const BACKGROUND_DIR = path.join(root, 'src/background');
// background のソース（入り口と src/background/ の全モジュール）
const BACKGROUND = [
  path.join(root, 'src/entrypoints/background.ts'),
  ...fs
    .readdirSync(BACKGROUND_DIR)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(BACKGROUND_DIR, f)),
];
const POPUP = path.join(root, 'src/entrypoints/popup/main.ts');

// 時計は作り物にする（tests/fake-clock.ts）。待ち行列の 1.5 秒の間隔なども、実際には待たない
useSteppedClock();
const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const gofileTab = (id: number, contentId: string, extra: Partial<FakeTab> = {}): FakeTab => ({
  id,
  windowId: 1,
  url: `https://gofile.io/d/${contentId}`,
  title: `${contentId} · Gofile`,
  active: false,
  pinned: false,
  status: 'complete',
  ...extra,
});

let loaded: Promise<void> | undefined;
beforeEach(async () => {
  // 最初の 1 回だけ読み込んで main() でリスナーを登録する（service worker が起きた時と同じ）
  loaded ??= import('../src/entrypoints/background').then((m) => {
    m.default.main();
  });
  await loaded;
  await sleep(300); // 前のテストの遅らせた処理（バッジ・自動の重複整理・後ろで開くタブ）を終わらせてから片付ける
  for (const area of ['sync', 'local', 'session'] as const) chrome.storage[area].clear();
  chrome._state.tabs.length = 0;
  chrome._state.executeScript = async () => [{ result: false }];
  chrome.alarms.names.clear();
  jd.reset();
});

// ---- ダウンロード済み（done）の引き方 ----
// done は { contentId: 時刻 } の普通のオブジェクトなので、`id in done` だと
// constructor・toString など Object のプロトタイプにある名前を「済み」と取り違える

test('openList: プロトタイプにある名前の ID を「済み」として飛ばさない', async () => {
  chrome.storage.local.data.done = { Real11: Date.now() };
  const r = await sendMessage(chrome, { type: 'openList', text: 'https://gofile.io/d/constructor\nhttps://gofile.io/d/Real11' });
  assert.deepEqual(r.skipped, { open: 0, queued: 0, notFound: 0, done: 1, full: 0 });
  assert.equal(r.queued, 1);
});

test('自動の済み整理: 済みのタブは閉じ、プロトタイプにある名前の ID のタブは閉じない', async () => {
  chrome.storage.local.data.done = { Real11: Date.now() };
  chrome._state.tabs.push(gofileTab(1, 'Real11'), gofileTab(2, 'toString'), gofileTab(3, 'valueOf'));
  for (const t of chrome._state.tabs.slice()) chrome.tabs.onUpdated.emit(t.id, { url: t.url }, t);
  await sleep(600);
  assert.deepEqual(
    chrome._state.tabs.map((t) => t.id),
    [2, 3],
  );
});

test('done は isDone で引く（`id in done`・`done[id]` で読まない）', () => {
  for (const file of [...BACKGROUND, POPUP]) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /\bin done\b/, file);
    assert.doesNotMatch(src, /\bdone\[[^\]]+\](?!\s*=[^=])/, file); // 書き込み（done[id] = …）だけは許す
  }
});

test('履歴（log）と済み（done）を書くのは log.ts・done.ts だけ（どちらも withLog の列に並べる）', () => {
  const owners = ['log.ts', 'done.ts'].map((f) => path.join(BACKGROUND_DIR, f));
  for (const file of BACKGROUND.filter((f) => !owners.includes(f))) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /storage\.local\.(set|remove)\(\s*(\{\s*)?['"]?(log|done)\b/, file);
  }
  for (const file of owners) assert.match(fs.readFileSync(file, 'utf8'), /withLog\(/, file);
});

// ---- 履歴を消す ----
// 履歴（storage.local の log）の読み書きは background の 1 本の列（withLog）に並べる。
// ほかの書き込みの「読んでから書くまで」の間に消すと、消した履歴が書き戻されてしまうため

test('clearLog: 書き込み中の履歴があっても、消したものが戻らない', async () => {
  const old = { url: 'https://gofile.io/d/Old111', contentId: 'Old111', title: '', reason: 'duplicate', at: Date.now() - 1000 };
  chrome.storage.local.data.log = [old];
  chrome._state.tabs.push(gofileTab(5, 'Gone11', { title: 'Content not found · Gofile' }));

  // 不存在のタブを閉じて履歴に足す処理を、履歴を読んだところで止める
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    chrome.storage.local.hooks.beforeGet = async (keys) => {
      if (keys !== 'log' && !(Array.isArray(keys) && keys.includes('log'))) return;
      chrome.storage.local.hooks.beforeGet = null;
      resolve();
      await new Promise<void>((r) => {
        release = r;
      });
    };
  });
  await sendMessage(chrome, { type: 'notFound', contentId: 'Gone11' }, { tab: { id: 5 } });
  await reached;

  const cleared = sendMessage(chrome, { type: 'clearLog' });
  await sleep(50);
  release();
  await cleared;
  await sleep(50);
  assert.deepEqual(chrome.storage.local.data.log, []);
});

test('ポップアップと設定の画面は storage.local に書かない（履歴や済みの書き込みは background に頼む）', () => {
  for (const file of [POPUP, path.join(root, 'src/entrypoints/options/main.ts')]) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /storage\.local\.(set|remove|clear)\b/, file);
  }
});

// ---- パスワード待ち ----
// Chrome はページの中で URL だけが変わった時（pushState・ハッシュ・戻る）にも onUpdated で status: 'loading' を出す。
// その時に記録を消すと、content.js は同じ ID を知らせ直さないので、入力を待っているのに数から消える。
// 記録を消すのは、新しいページが始まった時（content.js の loaded・tooMany）・閉じた時・入力が済んだ時だけにする

test('パスワード待ち: ページの中で URL が変わった（status: loading）だけでは記録を消さない', async () => {
  chrome._state.tabs.push(gofileTab(7, 'Pw1111', { title: 'Files · Gofile' }));
  await sendMessage(chrome, { type: 'password', contentId: 'Pw1111' }, { tab: { id: 7 } });
  await sleep(50);
  chrome.tabs.onUpdated.emit(7, { status: 'loading', url: 'https://gofile.io/d/Pw1111#x' }, chrome._state.tabs[0]);
  await sleep(300);
  assert.deepEqual(chrome.storage.session.data.password, { 7: 'Pw1111' });
});

test('パスワード待ち: 新しいページが始まったら（loaded・tooMany）記録を消す', async () => {
  chrome._state.tabs.push(gofileTab(7, 'Pw1111'), gofileTab(8, 'Pw2222'));
  await sendMessage(chrome, { type: 'password', contentId: 'Pw1111' }, { tab: { id: 7 } });
  await sendMessage(chrome, { type: 'password', contentId: 'Pw2222' }, { tab: { id: 8 } });
  await sendMessage(chrome, { type: 'loaded' }, { tab: { id: 7 } });
  await sendMessage(chrome, { type: 'tooMany', contentId: 'Pw2222' }, { tab: { id: 8 } });
  await sleep(50);
  assert.deepEqual(chrome.storage.session.data.password, {});
});

test('パスワード待ち: 読み込み直してもまだ待っていれば、loaded のあとの知らせで記録が残る', async () => {
  chrome._state.tabs.push(gofileTab(7, 'Pw1111'));
  await sendMessage(chrome, { type: 'password', contentId: 'Pw1111' }, { tab: { id: 7 } });
  // content.js は読み込むたびに loaded を送り、まだ待っていれば続けて password を送る
  await sendMessage(chrome, { type: 'loaded' }, { tab: { id: 7 } });
  await sendMessage(chrome, { type: 'password', contentId: 'Pw1111' }, { tab: { id: 7 } });
  await sleep(50);
  assert.deepEqual(chrome.storage.session.data.password, { 7: 'Pw1111' });
});

// ---- バッジ ----
// タブが変わるたびに数え直すので、数えるのに要らない済みの記録（最大 2 万件）は読まない

test('バッジ: 数え直す時に済みの記録（done）を読まない', async () => {
  chrome.storage.local.data.done = { Real11: Date.now() };
  chrome._state.tabs.push(gofileTab(1, 'Aaa111'), gofileTab(2, 'Aaa111', { pinned: true }));
  const read: unknown[] = [];
  chrome.storage.local.hooks.beforeGet = async (keys) => {
    read.push(keys);
  };
  chrome.tabs.onUpdated.emit(1, { status: 'complete' }, chrome._state.tabs[0]);
  await sleep(400);
  assert.equal(chrome.action.badge.text, '1');
  assert.ok(!read.some((k) => k === 'done' || (Array.isArray(k) && k.includes('done'))), JSON.stringify(read));
});

test('バッジ: ツールチップに数の内訳を出し、0 なら名前だけにする', async () => {
  chrome._state.tabs.push(gofileTab(1, 'Aaa111'), gofileTab(2, 'Aaa111'), gofileTab(7, 'Pw1111'));
  await sendMessage(chrome, { type: 'password', contentId: 'Pw1111' }, { tab: { id: 7 } });
  await sleep(400);
  assert.equal(chrome.action.badge.text, '2');
  assert.equal(chrome.action.badge.title, 'JD2 Link Manager\n手を付けたほうがいいタブ：重複 1・パスワード待ち 1');

  chrome._state.tabs.length = 0;
  chrome.tabs.onRemoved.emit(1, {});
  await sleep(400);
  assert.equal(chrome.action.badge.text, '');
  assert.equal(chrome.action.badge.title, 'JD2 Link Manager');
});

// ---- 済みの記録の読み込み ----
const extensionPage = { url: 'chrome-extension://test-extension-id/options.html', tab: { id: 50 } };

test('importDone: 新しい時刻を残して合わせ、増えた数を返す', async () => {
  chrome.storage.local.data.done = { Aaa111: 5, Bbb222: 5 };
  const r = await sendMessage(chrome, { type: 'importDone', done: { Bbb222: 9, Ccc333: 1, Aaa111: 1 } }, extensionPage);
  assert.deepEqual(r, { added: 1, updated: 1, total: 3 });
  assert.deepEqual(chrome.storage.local.data.done, { Aaa111: 5, Bbb222: 9, Ccc333: 1 });
});

test('importDone: 拡張機能のページ以外（Gofile のページの content script など）からは受け付けない', async () => {
  chrome.storage.local.data.done = { Aaa111: 5 };
  const r = await sendMessage(
    chrome,
    { type: 'importDone', done: { Evil11: 1 } },
    { url: 'https://gofile.io/d/Aaa111', tab: { id: 3 } },
  );
  assert.equal(r, undefined);
  assert.deepEqual(chrome.storage.local.data.done, { Aaa111: 5 });
});

test('ポップアップ・設定の画面向けの頼みは、Gofile のページの content script からは受け付けない', async () => {
  const log = [{ url: 'https://gofile.io/d/Aaa111', reason: 'notFound', at: 1 }];
  chrome.storage.local.data.log = log;
  const fromPage = { url: 'https://gofile.io/d/Aaa111', tab: { id: 3 } };
  for (const type of ['clearLog', 'clearDone', 'queueClear', 'scanAll', 'status']) {
    assert.equal(await sendMessage(chrome, { type }, fromPage), undefined, type);
  }
  assert.equal(await sendMessage(chrome, { type: 'openList', text: 'gofile.io/d/Bbb222' }, fromPage), undefined);
  assert.deepEqual(chrome.storage.local.data.log, log);
  assert.equal(chrome.storage.local.data.openQueue, undefined);
  // ポップアップからなら受け付ける
  await sendMessage(chrome, { type: 'clearLog' });
  assert.deepEqual(chrome.storage.local.data.log ?? [], []);
});

test('importDone: 形の違う記録は合わせない', async () => {
  chrome.storage.local.data.done = { Aaa111: 5 };
  const r = await sendMessage(chrome, { type: 'importDone', done: { 'bad-id': 1, Ok1111: 'x' } }, extensionPage);
  assert.deepEqual(r, { added: 0, updated: 0, total: 1, invalid: 2 });
  assert.deepEqual(chrome.storage.local.data.done, { Aaa111: 5 });
});

// ---- 右クリックで開いた結果の知らせ ----
test('右クリック: 開いた結果を、右クリックしたページに知らせる', async () => {
  chrome._state.tabs.push(gofileTab(5, 'Page11'));
  const calls: { target: unknown; args?: unknown[] }[] = [];
  chrome._state.executeScript = async (opts) => {
    calls.push(opts as { target: unknown; args?: unknown[] });
    return [{ result: null }];
  };
  const r = await globalThis.handleMenuClick(
    { menuItemId: 'openGofileLinks', linkUrl: 'https://gofile.io/d/Page11', frameId: 0, editable: false, pageUrl: '' },
    { id: 5 } as Parameters<typeof globalThis.handleMenuClick>[1],
  );
  assert.deepEqual(r, { queued: 0, skipped: { open: 1, queued: 0, notFound: 0, done: 0, full: 0 }, unreadable: 0 });
  await sleep(50);
  const toast = calls.find((c) => Array.isArray(c.args));
  assert.deepEqual(toast?.target, { tabId: 5 });
  assert.deepEqual(toast?.args, ['開くものはありませんでした。飛ばした分：開いている 1']);
});

test('右クリック: Gofile のリンクが見つからなければ、そう知らせる', async () => {
  chrome._state.tabs.push(gofileTab(5, 'Page11'));
  const calls: { args?: unknown[] }[] = [];
  chrome._state.executeScript = async (opts) => {
    const o = opts as { args?: unknown[] };
    calls.push(o);
    return [{ result: o.args ? null : 'https://example.com/\nただの文' }];
  };
  const r = await globalThis.handleMenuClick({ menuItemId: 'openGofileLinks', frameId: 0, editable: false, pageUrl: '' }, {
    id: 5,
  } as Parameters<typeof globalThis.handleMenuClick>[1]);
  assert.deepEqual(r, { queued: 0, skipped: { open: 0, queued: 0, notFound: 0, done: 0, full: 0 }, unreadable: 2 });
  await sleep(50);
  assert.deepEqual(calls.find((c) => c.args)?.args, ['Gofile のリンクは見つかりませんでした']);
});

// ---- 待ち行列（URL をまとめて開く・右クリック・履歴の「すべて開く」）----
// storage.local の openQueue に残し、REOPEN_GAP ずつ間隔をあけて開く。上限・一時停止・中止がある。
// storage.session の queueLive がない（ブラウザを起動し直した・拡張機能を入れ直した）待ち行列は、開かずに一時停止にする

const openedIds = () => chrome._state.tabs.map((t) => (t.pendingUrl || t.url).replace('https://gofile.io/d/', ''));
// cond を満たすまで、時計を 20 ミリ秒ずつ進める。
// cond には、確かめたい最後の状態を書く（途中の目印で止めない）。時計を進めている間に予約した setImmediate は
// 1 ミリ秒後に回されるので、storage の読み書きが続く処理は 1 回ごとに時計が 1 ミリ秒進む。
// 20 ミリ秒の区切りがちょうど処理の途中に来ると、その時点で止まる（例：タブは開いたが、待ち行列からはまだ外していない）。
// 時計はテストが進めていない間も進む（tests/fake-clock.ts）ので、区切りがどこに来るかは決まっていない
async function waitFor(cond: () => boolean, timeout = 4000): Promise<void> {
  for (const end = Date.now() + timeout; !cond(); await sleep(20)) {
    if (Date.now() > end) throw new Error('時間内に条件を満たしませんでした');
  }
}
const queueOf = () => chrome.storage.local.data.openQueue as { items: { url: string }[]; paused: boolean } | undefined;
const item = (id: string) => ({ url: `https://gofile.io/d/${id}` });

test('待ち行列: 開いている途中でも足せる。待ち行列にある contentId は飛ばす', async () => {
  const r1 = await sendMessage(chrome, { type: 'openList', text: 'gofile.io/d/Que111\ngofile.io/d/Que222' });
  const r2 = await sendMessage(chrome, { type: 'openList', text: 'gofile.io/d/Que222\ngofile.io/d/Que333' });
  assert.equal(r1.queued, 2);
  assert.deepEqual(r2, { queued: 1, skipped: { open: 0, queued: 1, notFound: 0, done: 0, full: 0 }, unreadable: 0 });
  await waitFor(() => openedIds().length === 3, 6000);
  assert.deepEqual(openedIds(), ['Que111', 'Que222', 'Que333']);
  await waitFor(() => !queueOf());
});

test('待ち行列: 開いている Gofile のタブが上限に達している間は開かず、閉じたら次を開く', async () => {
  chrome.storage.sync.data.openLimit = 1;
  chrome._state.tabs.push(gofileTab(1, 'Have11'));
  const r = await sendMessage(chrome, { type: 'openList', text: 'gofile.io/d/Next11' });
  assert.equal(r.queued, 1);
  await sleep(300);
  assert.deepEqual(openedIds(), ['Have11']);
  const st = await sendMessage(chrome, { type: 'status' });
  assert.deepEqual(st.queue, { remaining: 1, paused: false, waiting: true, limit: 1 });

  await chrome.tabs.remove(1);
  // タブを開いてから待ち行列から外すので、外し終わるまで待つ
  await waitFor(() => openedIds().includes('Next11') && !queueOf());
  assert.deepEqual(openedIds(), ['Next11']);
});

test('待ち行列: 一時停止の間は開かず、再開すると開く。中止すると空にする', async () => {
  chrome.storage.session.data.queueLive = true;
  chrome.storage.local.data.openQueue = { items: [item('Pau111'), item('Pau222')], paused: true };
  chrome.tabs.onRemoved.emit(999, {});
  await sleep(200);
  assert.deepEqual(openedIds(), []);
  assert.equal((await sendMessage(chrome, { type: 'status' })).queue.paused, true);

  await sendMessage(chrome, { type: 'queueResume' });
  await waitFor(() => openedIds().length === 1);
  await sendMessage(chrome, { type: 'queuePause' });
  await sleep(1800); // 間隔（1.5 秒）を過ぎても、止めた後は開かない
  assert.deepEqual(openedIds(), ['Pau111']);
  assert.equal(queueOf()?.paused, true);

  await sendMessage(chrome, { type: 'queueClear' });
  assert.equal(queueOf(), undefined);
  assert.deepEqual((await sendMessage(chrome, { type: 'status' })).queue, {
    remaining: 0,
    paused: false,
    waiting: false,
    limit: 0,
  });
});

test('待ち行列: service worker が止まって起き直しても、残りを続けて開く', async () => {
  chrome.storage.session.data.queueLive = true;
  chrome.storage.local.data.openQueue = { items: [item('Wake11')], paused: false };
  chrome.alarms.onAlarm.emit({ name: 'openQueue' });
  await waitFor(() => openedIds().includes('Wake11'));
});

test('待ち行列: タブを開けなかった分は、待ち行列にも履歴にも残し、アラームで起きた時に続きから開く', async () => {
  await sleep(2000); // 前のテストの待ち行列が、開いた後の間隔（1.5 秒）を待ち終えて止まるまで
  const at = Date.now();
  const entries = [
    { url: 'https://gofile.io/d/Fail11', contentId: 'Fail11', title: '', reason: 'duplicate', at },
    { url: 'https://gofile.io/d/Fail22', contentId: 'Fail22', title: '', reason: 'duplicate', at: at - 1 },
  ];
  chrome.storage.local.data.log = entries;
  let tried = 0;
  // ウィンドウが 1 つもない時など
  const create = vi.spyOn(chrome.tabs, 'create').mockImplementation(async () => {
    tried++;
    throw new Error('No current window');
  });
  try {
    await sendMessage(chrome, { type: 'reopen', entries, focus: false });
    await sleep(5000);
    // 続けて失敗させず、次に起きるまで待つ
    assert.equal(tried, 1);
    assert.deepEqual(
      queueOf()?.items.map((i) => i.url),
      entries.map((e) => e.url),
    );
    assert.equal((chrome.storage.local.data.log as unknown[]).length, 2);
    assert.ok(chrome.alarms.names.has('openQueue'));
  } finally {
    create.mockRestore();
  }
  chrome.alarms.onAlarm.emit({ name: 'openQueue' });
  await waitFor(() => openedIds().length === 2 && !queueOf());
  assert.deepEqual(openedIds(), ['Fail11', 'Fail22']);
  // 「済みで閉じない」の印は background のメモリにも残るので、閉じて消しておく（後のテストが数える）
  for (const id of chrome._state.tabs.map((t) => t.id)) await chrome.tabs.remove(id);
  await waitFor(() => (chrome.storage.session.data.allowDone as number[]).length === 0);
});

test('待ち行列: ブラウザを起動し直した後に残っていた分は、開かずに一時停止にする', async () => {
  chrome.storage.local.data.openQueue = { items: [item('Boot11')], paused: false };
  chrome.tabs.onRemoved.emit(999, {});
  await waitFor(() => queueOf()?.paused === true);
  await sleep(100);
  assert.deepEqual(openedIds(), []);
  // 再開すれば開く
  await sendMessage(chrome, { type: 'queueResume' });
  await waitFor(() => openedIds().includes('Boot11'));
});

test('待ち行列: 待っている間に済み・不存在・開いている状態になったものは、開く時に飛ばす', async () => {
  chrome.storage.sync.data.openLimit = 1;
  chrome._state.tabs.push(gofileTab(1, 'Hold11'));
  await sendMessage(chrome, {
    type: 'openList',
    text: 'gofile.io/d/Late11\ngofile.io/d/Gone11\ngofile.io/d/Dupe11\ngofile.io/d/Keep11',
  });
  chrome.storage.local.data.done = { Late11: Date.now() };
  chrome.storage.local.data.log = [
    { url: 'https://gofile.io/d/Gone11', contentId: 'Gone11', title: '', reason: 'notFound', at: Date.now() },
  ];
  chrome._state.tabs.push(gofileTab(2, 'Dupe11'));
  chrome.storage.sync.data.openLimit = 3;
  chrome.storage.onChanged.emit({ openLimit: { newValue: 3 } }, 'sync');
  await waitFor(() => !queueOf());
  assert.deepEqual(openedIds(), ['Hold11', 'Dupe11', 'Keep11']);
});

test('待ち行列: 履歴の「すべて開く」は済み・不存在でも開き、済みで閉じない扱いにして履歴から外す', async () => {
  const at = Date.now();
  chrome.storage.local.data.done = { Hist11: at };
  const entries = [
    { url: 'https://gofile.io/d/Hist11', contentId: 'Hist11', title: '', reason: 'done', at },
    { url: 'https://gofile.io/d/Hist22', contentId: 'Hist22', title: '', reason: 'notFound', at: at - 1 },
  ];
  chrome.storage.local.data.log = entries;
  await sendMessage(chrome, { type: 'reopen', entries, focus: false });
  await waitFor(() => openedIds().length === 2);
  await waitFor(() => (chrome.storage.local.data.log as unknown[]).length === 0);
  const allowed = chrome.storage.session.data.allowDone as number[];
  assert.deepEqual(allowed.sort(), chrome._state.tabs.map((t) => t.id).sort());
});

test('待ち行列: ↻（1 件・そのタブへ移る）は、待ち行列が上限で止まっていてもすぐ開く', async () => {
  chrome.storage.sync.data.openLimit = 1;
  chrome._state.tabs.push(gofileTab(1, 'Busy11'));
  await sendMessage(chrome, { type: 'openList', text: 'gofile.io/d/Wait11' });
  const e = { url: 'https://gofile.io/d/Now111', contentId: 'Now111', title: '', reason: 'duplicate', at: Date.now() };
  chrome.storage.local.data.log = [e];
  await sendMessage(chrome, { type: 'reopen', entries: [e], focus: true });
  assert.deepEqual(openedIds(), ['Busy11', 'Now111']);
  assert.equal(queueOf()?.items.length, 1);
});

test('待ち行列: 2,000 件を超えた分は入れない', async () => {
  chrome.storage.sync.data.openLimit = 1;
  chrome._state.tabs.push(gofileTab(1, 'Full11'));
  const text = Array.from({ length: 2001 }, (_, i) => `gofile.io/d/Q${i}x`).join('\n');
  const r = await sendMessage(chrome, { type: 'openList', text });
  assert.equal(r.queued, 2000);
  assert.equal(r.skipped.full, 1);
  assert.equal(queueOf()?.items.length, 2000);
});

test('待ち行列: 前の仕組み（開いている途中は断る・空くまで待つ）が残っていない', () => {
  for (const file of [...BACKGROUND, POPUP]) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /reopenState|getReopenState|openListWhenFree|reopenProgress/, file);
  }
  for (const f of ['open.ts', 'menu.ts', 'queue.ts']) {
    assert.doesNotMatch(fs.readFileSync(path.join(BACKGROUND_DIR, f), 'utf8'), /busy/, f);
  }
});

test('待ち行列: 開いたばかりで URL がまだ見えないタブも上限に数える（上限を超えて開かない）', async () => {
  chrome.storage.sync.data.openLimit = 2;
  chrome._state.tabs.push(gofileTab(1, 'Base11'));
  await sendMessage(chrome, { type: 'openList', text: 'gofile.io/d/Mid111\ngofile.io/d/Over11' });
  await waitFor(() => chrome._state.tabs.length === 2);
  // 読み込みの途中は、URL が Gofile に見えないことがある
  const created = chrome._state.tabs[1]!;
  created.pendingUrl = undefined;
  created.url = '';
  await sleep(2000); // 間隔（1.5 秒）を過ぎても開かない
  assert.equal(chrome._state.tabs.length, 2);
  assert.equal(queueOf()?.items.length, 1);
  assert.equal((await sendMessage(chrome, { type: 'status' })).queue.waiting, true);
});

// ---- ダウンロード済み：JD2 で落とし終えるのを見届ける ----
// Gofile のページから JD2 へ送れたら、JD2 のローカル API につながれば JD2 待ち（storage.local の jdPending）にし、
// 1 分ごとのアラームで JD2 の一覧を見て、落とし終えたら済み（done）にする。つながらなければ、すぐ済みにする

const doneIds = () => Object.keys((chrome.storage.local.data.done as object | undefined) ?? {});
const pendingOf = () => chrome.storage.local.data.jdPending as Record<string, { seenAt?: number }> | undefined;
const jdLink = (uuid: number, id: string, finished: boolean) => ({
  uuid,
  url: `https://gofile.io/d/${id}`,
  finished,
  running: !finished,
  bytesLoaded: finished ? 100 : 10,
  bytesTotal: 100,
  speed: 0,
});
// Gofile のページ（タブ tabId）の「JD2 へ送る」で送る。Click'n'Load は受け付ける（ローカル API は jd.apiOnline しだい）
const sent = (urls: string[], tabId = 5) => {
  jd.online = true;
  return sendMessage(chrome, { type: 'cnlSend', urls }, { tab: { id: tabId, url: urls[0] }, url: urls[0] });
};

test('JD2 待ち: JD2 につながらなければ、送れた時にすぐ済みにする（#file= 付きは覚えない）', async () => {
  chrome._state.tabs.push(gofileTab(5, 'Off111'));
  jd.apiOnline = false;
  await sent(['https://gofile.io/d/Off111', 'https://gofile.io/d/Part11#file=abc']);
  await waitFor(() => doneIds().length === 1, 8000);
  assert.deepEqual(doneIds(), ['Off111']);
  assert.equal(pendingOf(), undefined);
  assert.ok(!chrome.alarms.names.has('jdWatch'));
  // 送ったタブは閉じない扱いにする
  assert.ok((chrome.storage.session.data.allowDone as number[]).includes(5));
});

test('JD2 待ち: 接続先が空（見届けない）なら JD2 を呼ばずにすぐ済みにする', async () => {
  chrome.storage.sync.data.jdApiUrl = '';
  jd.online = true;
  await sent(['https://gofile.io/d/NoJd11']);
  await waitFor(() => doneIds().includes('NoJd11'));
  // 呼んだのは送る（Click'n'Load）だけ
  assert.deepEqual(jd.calls, ['flashgot']);
  assert.equal(pendingOf(), undefined);
});

test('JD2 待ち: つながれば待ちにし、JD2 で落とし終えたら済みにして見張りを止める', async () => {
  jd.online = true;
  jd.downloads = [jdLink(1, 'Wait11', false), jdLink(2, 'Wait11', true), jdLink(3, 'Other1', false)];
  chrome._state.tabs.push(gofileTab(5, 'Wait11'));
  await sent(['https://gofile.io/d/Wait11']);
  // 送った直後にも 1 回見る（一覧で見えた時刻を覚える）
  await waitFor(() => !!pendingOf()?.Wait11?.seenAt);
  assert.deepEqual(doneIds(), []);
  assert.ok(chrome.alarms.names.has('jdWatch'));
  // JD2 へのリクエストの Origin を外す決まりを、呼ぶ前に入れている
  assert.deepEqual(
    chrome.declarativeNetRequest.sessionRules.map((r) => r.id),
    [1],
  );

  // まだ落としている途中：待ちのまま
  chrome.alarms.onAlarm.emit({ name: 'jdWatch' });
  await sleep(500);
  assert.deepEqual(doneIds(), []);
  assert.ok(pendingOf()?.Wait11);

  // 落とし終えた
  jd.downloads = [jdLink(1, 'Wait11', true), jdLink(2, 'Wait11', true), jdLink(3, 'Other1', false)];
  chrome.alarms.onAlarm.emit({ name: 'jdWatch' });
  await waitFor(() => doneIds().includes('Wait11') && !pendingOf() && !chrome.alarms.names.has('jdWatch'));
});

test('JD2 待ち: 送る前から JD2 にあった完了だけでは済みにせず、送ってから入ったリンク（応答を待つ間も）を見て済みにする', async () => {
  const old = { ...jdLink(1, 'Again1', true), addedDate: Date.now() - 60_000 };
  jd.downloads = [old];
  chrome._state.tabs.push(gofileTab(5, 'Again1'));
  let open!: () => void;
  jd.flashgotGate = new Promise((r) => {
    open = r;
  });
  const sending = sent(['https://gofile.io/d/Again1']);
  await waitFor(() => jd.flashgot.length === 1);
  const duringSend = Date.now();
  await sleep(1000); // JD2 の応答を待っている間
  open();
  await sending;
  await waitFor(() => !!pendingOf()?.Again1?.seenAt);
  chrome.alarms.onAlarm.emit({ name: 'jdWatch' });
  await sleep(500);
  assert.deepEqual(doneIds(), []);
  assert.ok(pendingOf()?.Again1);

  jd.downloads = [old, { ...jdLink(2, 'Again1', true), addedDate: duringSend }];
  for (let i = 0; i < 2; i++) {
    chrome.alarms.onAlarm.emit({ name: 'jdWatch' });
    await sleep(500);
  }
  assert.deepEqual(doneIds(), ['Again1']);
});

test('JD2 待ち: 見張りの途中で JD2 につながらなくなっても、待ちのまま変えない', async () => {
  const entry = { sentAt: Date.now(), links: {} };
  chrome.storage.local.data.jdPending = { Gap111: entry };
  chrome.alarms.names.add('jdWatch');
  chrome.alarms.onAlarm.emit({ name: 'jdWatch' });
  await sleep(8000); // 呼び直しを待ち終える
  assert.ok(jd.calls.includes('downloadsV2/queryLinks'));
  assert.deepEqual(pendingOf(), { Gap111: entry });
  assert.deepEqual(doneIds(), []);
  assert.ok(chrome.alarms.names.has('jdWatch'));
});

test('JD2 待ち: 一覧に出てこないまま 10 分たったら、済みにせず待ちから外す', async () => {
  jd.online = true;
  chrome.storage.local.data.jdPending = { Lost11: { sentAt: Date.now() - 11 * 60_000, links: {} } };
  chrome.alarms.names.add('jdWatch');
  chrome.alarms.onAlarm.emit({ name: 'jdWatch' });
  await waitFor(() => !pendingOf() && !chrome.alarms.names.has('jdWatch'));
  assert.deepEqual(doneIds(), []);
});

test('JD2 待ち: 見届けない設定に変えたら、待っていたものは次の見張りで済みにする', async () => {
  chrome.storage.sync.data.jdApiUrl = '';
  chrome.storage.local.data.jdPending = { Turn11: { sentAt: Date.now(), links: {} } };
  chrome.alarms.onAlarm.emit({ name: 'jdWatch' });
  await waitFor(() => doneIds().includes('Turn11') && !pendingOf());
});

// ---- 通知 ----
const watchOnce = async () => {
  chrome.alarms.names.add('jdWatch');
  chrome.alarms.onAlarm.emit({ name: 'jdWatch' });
  await sleep(500);
};
const doneEntry = (name?: string) => ({ ...(name ? { name } : {}), sentAt: Date.now() - 60_000, links: {} });

test('通知: 送ったタブの名前を覚え、落とし終えたら残りの数と一緒に知らせる', async () => {
  chrome._state.notifications.length = 0;
  jd.online = true;
  jd.downloads = [jdLink(1, 'Name11', false)];
  chrome._state.tabs.push({ ...gofileTab(5, 'Name11'), title: 'なまえ · Gofile' });
  await sent(['https://gofile.io/d/Name11']);
  await waitFor(() => !!pendingOf()?.Name11?.seenAt);
  assert.equal((pendingOf()!.Name11 as { name?: string }).name, 'なまえ');
  chrome.storage.local.data.jdPending = { ...pendingOf(), Rest11: { sentAt: Date.now(), links: {} } };
  assert.deepEqual(chrome._state.notifications, []);
  jd.downloads = [jdLink(1, 'Name11', true)];
  await watchOnce();
  assert.deepEqual(chrome._state.notifications, [
    { id: 'done', title: 'JD2 で 1 件を落とし終えました', message: '「なまえ」\n残り 1 件' },
  ]);
});

test('通知: 待ちから外したら、理由を知らせる。設定がオフなら出さない', async () => {
  chrome._state.notifications.length = 0;
  jd.online = true;
  const lost = { Lost11: { sentAt: Date.now() - 11 * 60_000, links: {} } };
  chrome.storage.local.data.jdPending = lost;
  await watchOnce();
  assert.deepEqual(
    chrome._state.notifications.map((n) => n.id),
    ['dropped'],
  );
  assert.match(chrome._state.notifications[0]!.message, /「Lost11」\n送ってから 10 分たっても/);
  chrome._state.notifications.length = 0;
  chrome.storage.sync.data.notifyJd = false;
  chrome.storage.local.data.jdPending = lost;
  await watchOnce();
  assert.equal(pendingOf(), undefined);
  assert.deepEqual(chrome._state.notifications, []);
});

test('通知: JD2 で失敗したら 1 回だけ知らせ、待ちの記録に様子を残す', async () => {
  chrome._state.notifications.length = 0;
  jd.online = true;
  const failedLink = { ...jdLink(1, 'Fail11', false), running: false, statusIconKey: 'false' };
  jd.downloads = [failedLink];
  chrome.storage.local.data.jdPending = { Fail11: doneEntry('だめ') };
  const stateOf = () => (pendingOf()?.Fail11 as { state?: string } | undefined)?.state;
  await watchOnce();
  assert.equal(stateOf(), 'failed');
  assert.deepEqual(chrome._state.notifications, [
    { id: 'failed', title: '1 件に、JD2 で失敗したファイルがあります', message: '「だめ」\nJD2 でやり直すと、続けて見届けます' },
  ]);
  // JD2 でやり直して、また失敗しても、もう知らせない
  jd.downloads = [jdLink(1, 'Fail11', false)];
  await watchOnce();
  assert.equal(stateOf(), 'active');
  jd.downloads = [failedLink];
  await watchOnce();
  assert.equal(stateOf(), 'failed');
  assert.equal(chrome._state.notifications.length, 1);
  // やり直して落とし終えたら、済みになる
  jd.downloads = [jdLink(1, 'Fail11', true)];
  await watchOnce();
  assert.ok(doneIds().includes('Fail11'));
});

test('通知: JD2 につながらず見届けずに済みにしたら、初めの 1 回だけ知らせ、数を残す。つながったら消す', async () => {
  chrome._state.notifications.length = 0;
  const unwatched = () => chrome.storage.local.data.unwatched;
  jd.apiOnline = false;
  await sent(['https://gofile.io/d/Unw111']);
  await waitFor(() => unwatched() === 1, 8000);
  await sent(['https://gofile.io/d/Unw222']);
  await waitFor(() => unwatched() === 2, 8000);
  await sleep(500);
  assert.deepEqual(
    chrome._state.notifications.map((n) => n.id),
    ['unwatched'],
  );
  jd.apiOnline = true;
  await sent(['https://gofile.io/d/Unw333']);
  await waitFor(() => !!(pendingOf() as Record<string, unknown> | undefined)?.Unw333 && unwatched() === undefined, 8000);
});

test('通知: 見届けない設定に変えたための済みは、知らせない', async () => {
  chrome._state.notifications.length = 0;
  chrome.storage.sync.data.jdApiUrl = '';
  chrome.storage.local.data.jdPending = { Turn22: doneEntry('x') };
  await watchOnce();
  assert.ok(doneIds().includes('Turn22'));
  assert.deepEqual(chrome._state.notifications, []);
});

test('JD2 待ち: 済みの記録を消すと、JD2 待ちも消す', async () => {
  chrome.storage.local.data.done = { Aaa111: 1 };
  chrome.storage.local.data.jdPending = { Bbb222: { sentAt: Date.now(), links: {} } };
  await sendMessage(chrome, { type: 'clearDone' });
  assert.equal(chrome.storage.local.data.done, undefined);
  assert.equal(pendingOf(), undefined);
});

test('JD2 待ち: ブラウザを起動した時、待ちが残っていれば見張りを続ける', async () => {
  chrome.storage.local.data.jdPending = { Boot22: { sentAt: Date.now(), links: {} } };
  chrome.runtime.onStartup.emit();
  await waitFor(() => chrome.alarms.names.has('jdWatch'));
});

test('checkJd: 設定の画面から JD2 につながるか確かめる（拡張機能のページからだけ受け付ける）', async () => {
  const fromOptions = { url: 'chrome-extension://test-extension-id/options.html' };
  jd.online = true;
  assert.deepEqual(await sendMessage(chrome, { type: 'checkJd', url: '127.0.0.1:3128' }, fromOptions), { version: jd.version });
  assert.match(
    (await sendMessage(chrome, { type: 'checkJd', url: 'http://192.168.0.2:3128' }, fromOptions)).error,
    /127\.0\.0\.1/,
  );
  assert.equal(
    await sendMessage(chrome, { type: 'checkJd', url: '127.0.0.1:3128' }, { url: 'https://gofile.io/d/Aaa111' }),
    undefined,
  );
  jd.online = false;
  const off = sendMessage(chrome, { type: 'checkJd', url: '127.0.0.1:3128' }, fromOptions, { timeout: 10_000 });
  await sleep(4000);
  assert.match((await off).error, /つながりません/);
});

// ---- 見届けの結果を残し、1 件ずつ片付ける ----
const droppedOf = () =>
  chrome.storage.local.data.jdDropped as Record<string, { why: string; name?: string; dir?: string }> | undefined;
const fromPopup = { url: 'chrome-extension://test-extension-id/popup.html' };

test('JD2 の一覧: 待ちから外したものを理由つきで残し、もう一度送ると前と同じ保存先へ送って待ちに戻す', async () => {
  jd.online = true;
  chrome.storage.sync.data.cnlDirs = ['D:\\a', 'D:\\b'];
  chrome.storage.local.data.jdPending = {
    Lost11: { name: 'なまえ', dir: 'D:\\b', sentAt: Date.now() - 11 * 60_000, links: {} },
  };
  await watchOnce();
  assert.equal(pendingOf(), undefined);
  const { at, ...entry } = droppedOf()!.Lost11 as { why: string; at: number };
  assert.deepEqual(entry, { name: 'なまえ', dir: 'D:\\b', why: 'notSeen' });
  assert.ok(Date.now() - at < 5_000);

  assert.deepEqual(await sendMessage(chrome, { type: 'jdSendAgain', id: 'Lost11' }, fromPopup), { ok: true });
  assert.equal(jd.flashgot.at(-1)?.get('dir'), 'D:\\b\\<jd:packagename>');
  await waitFor(() => !!pendingOf()?.Lost11 && droppedOf() === undefined);
  assert.deepEqual(doneIds(), []);
});

test('JD2 の一覧: 済みにする・消す。どちらも一覧から外れ、消しただけなら済みにしない', async () => {
  const entry = { sentAt: Date.now(), links: {} };
  chrome.storage.local.data.jdPending = { Wait11: entry, Wait22: entry };
  chrome.storage.local.data.jdDropped = { Drop11: { why: 'gone', at: Date.now() } };
  await sendMessage(chrome, { type: 'jdMarkDone', id: 'Drop11' }, fromPopup);
  assert.deepEqual(doneIds(), ['Drop11']);
  assert.equal(droppedOf(), undefined);
  await sendMessage(chrome, { type: 'jdForget', id: 'Wait11' }, fromPopup);
  assert.deepEqual(Object.keys(pendingOf()!), ['Wait22']);
  // もう一覧に無いもの（古い画面から）は、済みにしない
  await sendMessage(chrome, { type: 'jdMarkDone', id: 'Wait11' }, fromPopup);
  assert.deepEqual(doneIds(), ['Drop11']);
  // Gofile のページからは受け付けない
  const page = 'https://gofile.io/d/Wait22';
  assert.equal(
    await sendMessage(chrome, { type: 'jdForget', id: 'Wait22' }, { url: page, tab: { id: 1, url: page } }),
    undefined,
  );
  assert.deepEqual(Object.keys(pendingOf()!), ['Wait22']);
});

// ---- Gofile のほかの対応サイト（送って見届けるだけで、済みには残さない）----
test('ほかのサイト: アルバムを落とし終えたら、タブの名前で知らせる。済みには残さない', async () => {
  chrome._state.notifications.length = 0;
  jd.online = true;
  const id = 'https://bunkr.si/a/Alb111';
  const file = (uuid: number, finished: boolean) => ({ ...jdLink(uuid, '', finished), url: id });
  jd.downloads = [file(1, true), file(2, false)];
  chrome._state.tabs.push({ ...gofileTab(5, ''), url: `${id}?page=2`, title: '夏の写真 | Bunkr' });
  await globalThis.handleMenuClick({ menuItemId: 'sendPage', pageUrl: `${id}?page=2`, frameId: 0, editable: false }, {
    id: 5,
  } as Parameters<typeof globalThis.handleMenuClick>[1]);
  await waitFor(() => !!pendingOf()?.[id]?.seenAt);
  assert.equal((pendingOf()![id] as { name?: string }).name, '夏の写真');
  assert.deepEqual(chrome._state.notifications, []);

  jd.downloads = [file(1, true), file(2, true)];
  await watchOnce();
  assert.equal(pendingOf(), undefined);
  assert.deepEqual(doneIds(), []);
  assert.deepEqual(chrome._state.notifications, [
    { id: 'done', title: 'JD2 で 1 件を落とし終えました', message: '「夏の写真」' },
  ]);
});

test('ほかのサイト: JD2 のローカル API につながらない時は、済みにも「見届けずに済み」の数にも入れない', async () => {
  chrome._state.notifications.length = 0;
  jd.apiOnline = false;
  jd.online = true;
  await sendMessage(chrome, { type: 'sendList', text: 'https://bunkr.si/a/Alb222 https://gofile.io/d/Both11' }, undefined, {
    timeout: 20_000,
  });
  await waitFor(() => doneIds().length === 1, 8000);
  assert.deepEqual(doneIds(), ['Both11']);
  assert.equal(chrome.storage.local.data.unwatched, 1);
  assert.equal(pendingOf(), undefined);
});

test('ほかのサイト: 確かめられなかったものを、もう一度送れる', async () => {
  jd.online = true;
  const id = 'https://bunkr.si/a/Lost11';
  chrome.storage.local.data.jdDropped = { [id]: { why: 'notSeen', at: Date.now() } };
  assert.deepEqual(await sendMessage(chrome, { type: 'jdSendAgain', id }, fromPopup), { ok: true });
  assert.equal(jd.flashgot.at(-1)?.get('urls'), id);
  await waitFor(() => !!pendingOf()?.[id] && droppedOf() === undefined);
  assert.match((await sendMessage(chrome, { type: 'jdSendAgain', id: 'https://evil.example/a/x' }, fromPopup)).error, /送れる/);
});

test('JD2 の一覧: 保存先がもう設定に無ければ、ふだんの保存先へ送る', async () => {
  jd.online = true;
  chrome.storage.sync.data.cnlDirs = ['D:\\a'];
  chrome.storage.local.data.jdDropped = { Old111: { why: 'gone', at: Date.now(), dir: 'E:\\old' } };
  assert.deepEqual(await sendMessage(chrome, { type: 'jdSendAgain', id: 'Old111' }, fromPopup), { ok: true });
  assert.equal(jd.flashgot.at(-1)?.get('dir'), 'D:\\a\\<jd:packagename>');
  assert.match((await sendMessage(chrome, { type: 'jdSendAgain', id: '../x' }, fromPopup)).error, /送れる/);
});

// ---- まとめて閉じる（重複・済み）----
// 履歴を書くと、開いている Gofile のタブ全部にも届くので、まとめて 1 回で書いてから閉じる。
// 書いている間に利用者がタブを動かしていることがあるので、閉じる直前に今の様子で決め直す

type Log = { url: string; contentId: string; reason: string; at: number }[];
const logOf = () => (chrome.storage.local.data.log ?? []) as Log;
const openTabIds = () => chrome._state.tabs.map((t) => t.id);
// 「今すぐ整理」を押して、終わるのを待つ
async function scan(): Promise<Record<string, unknown>> {
  delete chrome.storage.local.data.lastScan;
  assert.deepEqual(await sendMessage(chrome, { type: 'scanAll' }), { started: true });
  await waitFor(() => !!chrome.storage.local.data.lastScan, 600_000);
  await sleep(50);
  return chrome.storage.local.data.lastScan as Record<string, unknown>;
}
// 次に履歴（log）を書く時に、書く前に fn を 1 回だけ動かす
function onNextLogWrite(fn: () => void): void {
  const { set } = chrome.storage.local;
  chrome.storage.local.set = async (items) => {
    if (!('log' in items)) return set(items);
    chrome.storage.local.set = set;
    fn();
    return set(items);
  };
}

test('まとめて閉じる: 重複を 120 枚閉じても、履歴の書き込みは数回で、1 枚ずつ残り、開き直すとその 1 件だけ外れる', async () => {
  chrome._state.tabs.push(gofileTab(1, 'Same11'), gofileTab(2, 'Other1'));
  for (let id = 3; id <= 122; id++) chrome._state.tabs.push(gofileTab(id, 'Same11', { title: `${id} · Gofile` }));
  let writes = 0;
  const { set } = chrome.storage.local;
  chrome.storage.local.set = async (items) => {
    if ('log' in items) writes++;
    return set(items);
  };
  const r = await scan();
  chrome.storage.local.set = set;
  assert.equal(r.duplicates, 120);
  assert.deepEqual(openTabIds(), [1, 2]);
  assert.ok(writes <= 5, `${writes} 回`);
  // 閉じた順に、新しいものが前
  const log = logOf() as unknown as { title: string; at: number }[];
  assert.deepEqual(
    log.map((e) => e.title),
    Array.from({ length: 120 }, (_, i) => `${122 - i} · Gofile`),
  );
  for (let i = 1; i < log.length; i++) assert.ok(log[i - 1]!.at > log[i]!.at);

  await sendMessage(chrome, { type: 'reopen', entries: [log[60]], focus: true });
  assert.deepEqual(logOf(), log.toSpliced(60, 1));
  chrome.tabs.onRemoved.emit(1, {}); // 「開き直した」の印を消す
});

test('まとめて閉じる: 履歴に残してから閉じる（途中で service worker が止まっても、閉じたタブは履歴にある）', async () => {
  chrome.storage.local.data.done = { Done11: 1, Done22: 1 };
  chrome._state.tabs.push(gofileTab(1, 'Same11'), gofileTab(2, 'Same11'), gofileTab(3, 'Done11'), gofileTab(4, 'Done22'));
  const { remove } = chrome.tabs;
  const seen: number[] = [];
  chrome.tabs.remove = async (id) => {
    const url = chrome._state.tabs.find((t) => t.id === id)?.url;
    if (logOf().some((e) => e.url === url)) seen.push(id);
    return remove(id);
  };
  await scan();
  chrome.tabs.remove = remove;
  assert.deepEqual(seen, [2, 3, 4]);
});

test('まとめて閉じる: 履歴に書けなければ閉じず、次の整理でまた閉じて履歴に残す', async () => {
  chrome._state.tabs.push(gofileTab(1, 'Same11'), gofileTab(2, 'Same11'));
  onNextLogWrite(() => {
    throw new Error('QUOTA_BYTES quota exceeded');
  });
  await scan();
  assert.deepEqual(openTabIds(), [1, 2]);
  assert.deepEqual(logOf(), []);
  await scan();
  assert.deepEqual(openTabIds(), [1]);
  assert.equal(logOf().length, 1);
});

test('まとめて閉じる: 待っている間にピン留めした・移動した・閉じた・開き直したタブは閉じず、履歴にも残さない', async () => {
  chrome.storage.local.data.done = Object.fromEntries(['Pin111', 'Move11', 'Shut11', 'Back11', 'Done11'].map((id) => [id, 1]));
  chrome._state.tabs.push(
    gofileTab(31, 'Pin111'),
    gofileTab(32, 'Move11'),
    gofileTab(33, 'Shut11'),
    gofileTab(34, 'Back11'),
    gofileTab(35, 'Done11'),
  );
  onNextLogWrite(() => {
    const [pin, move] = chrome._state.tabs;
    pin!.pinned = true;
    move!.url = 'https://gofile.io/d/Else11';
    chrome._state.tabs.splice(2, 1);
    // 履歴の行を押して、開いているタブへ移った（済みでも閉じない扱いになる）
    void sendMessage(chrome, { type: 'reopen', entries: [{ url: 'https://gofile.io/d/Back11', at: 1 }], focus: true });
  });
  await sendMessage(chrome, { type: 'scanAll' });
  await waitFor(() => !openTabIds().includes(35) && logOf().length === 1);
  assert.deepEqual(openTabIds(), [31, 32, 34]);
  assert.equal(logOf()[0]!.contentId, 'Done11');
  await waitFor(() => !!chrome.storage.local.data.lastScan);
  chrome.tabs.onRemoved.emit(34, {});
});

test('まとめて閉じる: 待っている間に残すタブを閉じていたら、重複のうちの 1 つを残す', async () => {
  chrome._state.tabs.push(gofileTab(1, 'Same11'), gofileTab(2, 'Same11'), gofileTab(3, 'Same11'));
  onNextLogWrite(() => {
    chrome._state.tabs.shift();
  });
  assert.equal((await scan()).duplicates, 1);
  assert.deepEqual(openTabIds(), [2]);
  assert.equal(logOf().length, 1);
});

test('まとめて閉じる: 待っている間に別のページへ移って、そこでまた重複になったタブは、前の URL の履歴で閉じない', async () => {
  chrome._state.tabs.push(gofileTab(1, 'Same11'), gofileTab(2, 'Same11'), gofileTab(3, 'Same11'), gofileTab(4, 'Else11'));
  onNextLogWrite(() => {
    chrome._state.tabs[1]!.url = 'https://gofile.io/d/Else11';
  });
  assert.equal((await scan()).duplicates, 1);
  assert.deepEqual(openTabIds(), [1, 2, 4]);
  assert.deepEqual(
    logOf().map((e) => e.contentId),
    ['Same11'],
  );
});

test('まとめて閉じる: 待っている間に重複のタブへ切り替えていたら、残すタブへ切り替えてから閉じる', async () => {
  chrome._state.tabs.push(gofileTab(1, 'Same11'), gofileTab(2, 'Same11'), gofileTab(3, 'Other1', { active: true }));
  onNextLogWrite(() => {
    chrome._state.tabs[2]!.active = false;
    chrome._state.tabs[1]!.active = true;
  });
  await scan();
  assert.deepEqual(
    chrome._state.tabs.map((t) => [t.id, t.active]),
    [
      [1, true],
      [3, false],
    ],
  );
});

test('まとめて閉じる: 閉じるのを引き止めるタブがあっても止まらない。あとで閉じるかもしれないので、履歴には残す', async () => {
  chrome._state.tabs.push(gofileTab(1, 'Same11'), gofileTab(2, 'Same11'), gofileTab(3, 'Same11'));
  const { remove } = chrome.tabs;
  chrome.tabs.remove = (id) => (id === 2 ? new Promise(() => {}) : remove(id));
  const r = await scan();
  chrome.tabs.remove = remove;
  assert.equal(r.duplicates, 1);
  assert.deepEqual(openTabIds(), [1, 2]);
  assert.equal(logOf().length, 2);
});

test('まとめて閉じる: 閉じている間に履歴を消したら、閉じられなかった分を片付けても、消した履歴は戻らない', async () => {
  chrome.storage.local.data.log = [
    { url: 'https://gofile.io/d/Old111', contentId: 'Old111', title: '', reason: 'done', at: Date.now() },
  ];
  chrome._state.tabs.push(gofileTab(1, 'Same11'), gofileTab(2, 'Same11'), gofileTab(3, 'Same11'));
  let cleared: Promise<unknown> | undefined;
  onNextLogWrite(() => {
    chrome._state.tabs.pop();
    cleared = sendMessage(chrome, { type: 'clearLog' });
  });
  await scan();
  await cleared;
  assert.deepEqual(openTabIds(), [1]);
  assert.deepEqual(logOf(), []);
});

test('済みのタブ: 凍ったタブ・応えないタブは今回は閉じずに先へ進み、応えるようになったら次に閉じる', async () => {
  chrome.storage.local.data.done = { Frozen1: 1, Silent1: 1, Done11: 1, Back11: 1 };
  chrome._state.tabs.push(
    gofileTab(41, 'Frozen1', { frozen: true }),
    gofileTab(42, 'Silent1'),
    gofileTab(43, 'Done11'),
    gofileTab(44, 'Back11'),
  );
  const asked: number[] = [];
  let silent = true;
  chrome._state.executeScript = async (...args) => {
    const { target, func } = args[0] as { target: { tabId: number }; func?: unknown };
    if (!func) return [{ result: null }]; // 「今すぐ整理」の判定（probe.js）
    asked.push(target.tabId);
    if (target.tabId === 42 && silent) return new Promise(() => {});
    return [{ result: target.tabId === 44 }]; // 44 は履歴をたどって開いたタブ
  };
  const clean = async () => {
    for (const t of chrome._state.tabs.slice()) chrome.tabs.onUpdated.emit(t.id, { url: t.url }, t);
    await sleep(6_000);
  };
  await clean();
  assert.deepEqual(openTabIds(), [41, 42, 44]);
  assert.deepEqual(asked, [42, 43, 44]);

  // 履歴をたどって開いたタブは、もう聞かない
  silent = false;
  chrome._state.tabs[0]!.frozen = false;
  asked.length = 0;
  await clean();
  assert.deepEqual(openTabIds(), [44]);
  assert.deepEqual(asked, [41, 42]);
  chrome.tabs.onRemoved.emit(44, {});
});

// ---- 今すぐ整理：1 枚ずつ確かめる ----
// 応えないタブがあっても必ず終わること、「ある」のに閉じないこと、Gofile へ読みに行く間隔を守ること

// 読み込み直すと after の形になるタブの作り物。events: タブの変化を知らせるか（知らせが届かなくても進むのを確かめる）
interface Page {
  title: string;
  probe?: 'notFound' | 'tooMany' | 'password' | null | 'silent';
  loadMs?: number; // 読み込みにかかる時間（Infinity なら終わらない）
  drawMs?: number; // 読み込んだあと、中身が出るまでの時間
}
function pages(after: Record<number, Page>, { events = true } = {}) {
  const log = { reloads: [] as { id: number; at: number }[], discards: [] as number[], probes: [] as number[] };
  const { reload, discard } = chrome.tabs;
  const drawn = new Set<number>();
  const change = (id: number, props: Partial<FakeTab>) => {
    const tab = chrome._state.tabs.find((t) => t.id === id);
    if (!tab) return;
    Object.assign(tab, props);
    if (events) chrome.tabs.onUpdated.emit(id, props, { ...tab });
  };
  chrome.tabs.reload = async (id) => {
    await reload(id);
    log.reloads.push({ id, at: Date.now() });
    drawn.delete(id);
    const { loadMs = 100, drawMs = 100, title } = after[id]!;
    change(id, { status: 'loading', discarded: false, frozen: false });
    if (loadMs === Infinity) return;
    setTimeout(() => change(id, { status: 'complete', title: 'Files · Gofile' }), loadMs);
    setTimeout(() => {
      drawn.add(id);
      change(id, { title });
    }, loadMs + drawMs);
  };
  chrome.tabs.discard = async (id) => {
    await discard(id);
    log.discards.push(id);
  };
  chrome._state.executeScript = async (...args) => {
    const { target } = args[0] as { target: { tabId: number } };
    log.probes.push(target.tabId);
    const tab = chrome._state.tabs.find((t) => t.id === target.tabId)!;
    const { probe = null } = after[target.tabId] ?? {};
    if (tab.frozen || probe === 'silent') return new Promise(() => {});
    const reloaded = log.reloads.some((r) => r.id === target.tabId);
    return [{ result: !reloaded || drawn.has(target.tabId) ? probe : null }];
  };
  const restore = () => {
    chrome.tabs.reload = reload;
    chrome.tabs.discard = discard;
  };
  return { ...log, restore };
}
const gone = { title: 'Content not found · Gofile', probe: 'notFound' } as const;
const asleep = { status: 'unloaded', discarded: true };

test('今すぐ整理: 応えないタブがあっても終わり、「確かめられなかった」に数えて閉じない', async () => {
  const page = pages({
    3: gone,
    ...Object.fromEntries([10, 11, 12, 13, 14, 15].map((id) => [id, { title: '', probe: 'silent' }])),
  });
  chrome._state.tabs.push(gofileTab(1, 'Here11'), gofileTab(3, 'Gone11', { title: gone.title }));
  for (let id = 10; id <= 15; id++) chrome._state.tabs.push(gofileTab(id, `Silent${id}`));
  const t0 = Date.now();
  const r = await scan();
  page.restore();
  assert.deepEqual([r.notFound, r.unchecked], [1, 6]);
  assert.deepEqual(openTabIds(), [1, 10, 11, 12, 13, 14, 15]);
  assert.ok(Date.now() - t0 < 10_000, `${Date.now() - t0} ミリ秒`);
});

test('今すぐ整理: 凍ったタブには聞かない。中身が出ているのがタイトルで分かれば触らず、分からなければ読み込み直して確かめる', async () => {
  const page = pages({
    2: gone,
    3: { title: 'Files · Gofile', probe: 'password' },
    4: { title: '⏳ 12:34:56 に再試行 (1/5) · Busy11', probe: 'tooMany' },
  });
  chrome._state.tabs.push(
    gofileTab(1, 'Here11', { frozen: true }),
    gofileTab(2, 'Gone11', { frozen: true, title: gone.title }),
    gofileTab(3, 'Pw1111', { frozen: true, title: 'Files · Gofile' }),
    gofileTab(4, 'Busy11', { frozen: true, title: '⏳ 12:34:56 に再試行 (1/5) · Busy11' }),
  );
  const r = await scan();
  page.restore();
  assert.deepEqual([r.notFound, r.unchecked], [1, 1]);
  assert.deepEqual(openTabIds(), [1, 3, 4]);
  assert.deepEqual(
    page.reloads.map((x) => x.id),
    [2, 3, 4],
  );
  assert.ok(!page.probes.includes(1));
  assert.deepEqual(page.discards, []); // 休止中ではなかったので、休止状態にはしない
});

for (const events of [true, false]) {
  test(`今すぐ整理: 休止中のタブを読み込み直して確かめる（タブの変化の知らせ${events ? 'あり' : 'が届かない時'}）`, async () => {
    const page = pages(
      {
        1: { title: 'Here11 · Gofile' },
        2: gone,
        3: { title: 'Files · Gofile', probe: 'password' },
        4: { title: 'gofile.io', probe: 'tooMany' },
        5: { title: 'Slow11 · Gofile', loadMs: 2_000, drawMs: 3_000 },
        6: { ...gone, loadMs: 2_000, drawMs: 3_000 },
        7: { title: '', loadMs: Infinity },
      },
      { events },
    );
    // 休止する前は中身が出ていた（今は不存在の）タブも、前のタイトルのまま「ある」としない
    for (let id = 1; id <= 7; id++) chrome._state.tabs.push(gofileTab(id, `Page${id}`, asleep));
    const r = await scan();
    page.restore();
    assert.deepEqual([r.notFound, r.unchecked], [2, 2]); // 確かめられなかった：Too many requests・読み込みが終わらない
    assert.deepEqual(openTabIds(), [1, 3, 4, 5, 7]);
    assert.deepEqual(
      page.discards.toSorted((a, b) => a - b),
      [1, 3, 5],
    );
    // Gofile へ読みに行くのは、1.5 秒の間に 3 枚まで
    for (const [i, { at }] of page.reloads.entries()) if (i >= 3) assert.ok(at - page.reloads[i - 3]!.at >= 1_490);
  });
}

test('今すぐ整理: 確かめている間に別のページへ移ったタブは閉じない', async () => {
  const page = pages({ 1: { ...gone, drawMs: 1_000 } });
  chrome._state.tabs.push(gofileTab(1, 'Gone11', asleep));
  setTimeout(() => {
    chrome._state.tabs[0]!.url = 'https://gofile.io/d/Else11';
  }, 600);
  const r = await scan();
  page.restore();
  assert.deepEqual([r.notFound, r.unchecked], [0, 1]);
  assert.deepEqual(openTabIds(), [1]);
});

test('今すぐ整理: 不存在のタブが多くても、履歴はまとめて書き、1 枚も漏れない。書けなかった分は閉じず、次の整理で閉じる', async () => {
  const ids = Array.from({ length: 60 }, (_, i) => i + 1);
  const page = pages(Object.fromEntries(ids.map((id) => [id, gone])));
  for (const id of ids) chrome._state.tabs.push(gofileTab(id, `Gone${id}`));
  let writes = 0;
  const { set } = chrome.storage.local;
  chrome.storage.local.set = async (items) => {
    if ('log' in items && ++writes === 2) throw new Error('QUOTA_BYTES quota exceeded');
    return set(items);
  };
  const first = await scan();
  chrome.storage.local.set = set;
  assert.ok(writes <= 6, `${writes} 回`);
  assert.ok((first.unchecked as number) > 0);
  assert.equal(first.notFound, 60 - openTabIds().length);
  assert.equal(first.unchecked, openTabIds().length);
  assert.equal(logOf().length, first.notFound);
  await scan();
  page.restore();
  assert.deepEqual(openTabIds(), []);
  assert.deepEqual(new Set(logOf().map((e) => e.contentId)), new Set(ids.map((id) => `Gone${id}`)));
  assert.equal(logOf().length, 60);
});

test('今すぐ整理: 確かめ終えてから閉じるまでの間に、ピン留めした・別のページへ移ったタブは閉じず、履歴にも残さない', async () => {
  const page = pages({ 1: gone, 2: gone, 3: gone });
  for (const id of [1, 2, 3]) chrome._state.tabs.push(gofileTab(id, `Gone${id}`));
  onNextLogWrite(() => {
    chrome._state.tabs.find((t) => t.id === 1)!.pinned = true;
    chrome._state.tabs.find((t) => t.id === 2)!.url = 'https://gofile.io/d/Else11';
  });
  const r = await scan();
  page.restore();
  assert.deepEqual([r.notFound, r.unchecked], [1, 2]);
  assert.deepEqual(openTabIds(), [1, 2]);
  assert.deepEqual(
    logOf().map((e) => e.contentId),
    ['Gone3'],
  );
});

test('今すぐ整理: 閉じるのを引き止めるタブがあっても終わり、閉じた数に入れない', async () => {
  const page = pages({ 1: gone, 2: gone });
  chrome._state.tabs.push(gofileTab(1, 'Gone1'), gofileTab(2, 'Gone2'));
  const { remove } = chrome.tabs;
  chrome.tabs.remove = (id) => (id === 1 ? new Promise(() => {}) : remove(id));
  const r = await scan();
  chrome.tabs.remove = remove;
  page.restore();
  assert.deepEqual([r.notFound, r.unchecked], [1, 1]);
  assert.deepEqual(openTabIds(), [1]);
});

test('今すぐ整理: リスナーは main() で 1 回だけ登録し、整理のたびに足さない', async () => {
  const count = () => [chrome.tabs.onUpdated, chrome.tabs.onRemoved].map((e) => e.listeners.length);
  const before = count();
  chrome._state.tabs.push(gofileTab(1, 'Here11'));
  await scan();
  assert.deepEqual(count(), before);
  for (const file of BACKGROUND.slice(1)) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\.addListener\(/, file);
});

// ---- 新しい版への切り替え（決まりそのもののテストは linkex-jd2-manager の tests/self-update.test.ts）----
test('新しい版: フォルダが入れ替わったら読み込み直す。待ち行列が動いている間・設定の画面を開いている間は待つ', async () => {
  const check = async () => {
    chrome.alarms.onAlarm.emit({ name: 'selfUpdate' });
    await sleep(10_500);
  };
  chrome._state.reloads = 0;
  extensionFiles['manifest.json'] = JSON.stringify({ version: '1.0.0' });
  await check();
  assert.equal(chrome._state.reloads, 0);

  extensionFiles['manifest.json'] = JSON.stringify({ version: '1.1.0' });
  // 上限で待っている待ち行列
  chrome.storage.sync.data.openLimit = 1;
  chrome._state.tabs.push(gofileTab(1, 'Open11'));
  await sendMessage(chrome, { type: 'openList', text: 'https://gofile.io/d/Next11' });
  chrome._state.notifications.length = 0;
  await check();
  await check();
  assert.equal(chrome._state.reloads, 0);
  assert.deepEqual(
    chrome._state.notifications.map((n) => n.id),
    ['update'],
  );

  await sendMessage(chrome, { type: 'queueClear' });
  chrome._state.ownPages.push({ contextType: 'TAB' });
  await check();
  assert.equal(chrome._state.reloads, 0);

  chrome._state.ownPages.length = 0;
  await check();
  assert.equal(chrome._state.reloads, 1);
});

test('新しい版: 頼みに返事をするまでは読み込み直さない', async () => {
  chrome._state.reloads = 0;
  extensionFiles['manifest.json'] = JSON.stringify({ version: '1.2.0' });
  jd.online = true;
  let release = () => {};
  jd.flashgotGate = new Promise<void>((r) => {
    release = r;
  });
  const page = { tab: { id: 9, url: 'https://gofile.io/d/Send11' }, url: 'https://gofile.io/d/Send11' };
  const sent = sendMessage(chrome, { type: 'cnlSend', urls: ['https://gofile.io/d/Send11'] }, page, { timeout: 60_000 });
  chrome.alarms.onAlarm.emit({ name: 'selfUpdate' });
  await sleep(10_500);
  assert.equal(chrome._state.reloads, 0);
  release();
  assert.deepEqual(await sent, { ok: true });
  chrome.alarms.onAlarm.emit({ name: 'selfUpdate' });
  await sleep(10_500);
  assert.equal(chrome._state.reloads, 1);
});
