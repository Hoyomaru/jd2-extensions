// JD2 へ送る（src/background/send.ts）のテスト。Gofile のページの中の画面がブリッジを通して送る頼みを、
// background に直接送って確かめる。chrome API は tests/fake-chrome.ts、JD2（Click'n'Load とローカル API）は createFakeJd の作り物。
// 実行: npm test
import { test, beforeEach, vi } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeChrome, createFakeJd, sendMessage } from './fake-chrome';

const chrome = createFakeChrome();
(globalThis as { chrome?: unknown }).chrome = chrome;
const jd = createFakeJd();
// リンクの受け口（tools/link-inbox）の作り物。待っているリンクと、返ってきた結果
const INBOX = 'http://127.0.0.1:8750';
const inbox = { waiting: [] as { id: string; url: string }[], results: [] as Record<string, unknown>[] };
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (!url.startsWith(INBOX)) return jd.fetch(input, init);
  if (url === `${INBOX}/items?app=gofile`) return Response.json({ items: inbox.waiting });
  const result = JSON.parse(String(init?.body)) as { id: string };
  inbox.results.push(result);
  inbox.waiting = inbox.waiting.filter((i) => i.id !== result.id);
  return Response.json({ final: true });
}) as typeof fetch;
const root = path.join(import.meta.dirname, '..');

vi.useFakeTimers({
  shouldAdvanceTime: true,
  advanceTimeDelta: 1,
  toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date'],
});
const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const waitFor = async (cond: () => boolean, ms = 3000) => {
  for (let t = 0; t < ms && !cond(); t += 10) await sleep(10);
  assert.ok(cond(), '待っても変わりませんでした');
};

// Gofile のページ（タブ 7）の content script から届いた形にする
const PAGE = 'https://gofile.io/d/AbC123';
const fromPage = { tab: { id: 7, url: PAGE }, url: PAGE, id: 'test-extension-id' };
const send = (msg: Record<string, unknown>, sender: Record<string, unknown> = fromPage) =>
  sendMessage(chrome, { type: 'cnlSend', ...msg }, sender, { timeout: 120_000 });
const local = () => chrome.storage.local.data as Record<string, any>;

let loaded: Promise<void> | undefined;
beforeEach(async () => {
  loaded ??= import('../src/entrypoints/background').then((m) => {
    m.default.main();
  });
  await loaded;
  await sleep(300);
  for (const area of ['sync', 'local', 'session'] as const) chrome.storage[area].clear();
  // 落とし終えるのを見届けない（送れたらすぐ済みにする）
  chrome.storage.sync.data.jdApiUrl = '';
  chrome._state.tabs.length = 0;
  chrome._state.tabs.push({
    id: 7,
    windowId: 1,
    url: PAGE,
    title: 'AbC123 · Gofile',
    active: true,
    pinned: false,
    status: 'complete',
  });
  chrome._state.tabMessages.length = 0;
  chrome._state.grantedOrigins.clear();
  chrome.alarms.names.clear();
  jd.reset();
  jd.online = true;
});

test('送れたら：設定の開始方法と保存先で /flashgot に送り、履歴に残し、済みにする', async () => {
  chrome.storage.sync.data.cnlDirs = ['D:\\dl'];
  const r = await send({ urls: [PAGE, 'https://gofile.io/d/Part11#file=f1'], password: 'pw', dir: 'D:\\dl', autoStart: true });
  assert.deepEqual(r, { ok: true });
  assert.equal(jd.flashgot.length, 1);
  const body = jd.flashgot[0]!;
  assert.equal(body.get('urls'), `${PAGE}\nhttps://gofile.io/d/Part11#file=f1`);
  assert.equal(body.get('dir'), 'D:\\dl\\<jd:packagename>');
  assert.equal(body.get('autostart'), '1');
  assert.equal(body.get('dpass'), 'pw\npw');
  assert.equal(body.get('source'), PAGE);
  assert.deepEqual(
    local().sendHistory.map((e: { url: string }) => e.url),
    [PAGE, 'https://gofile.io/d/Part11#file=f1'],
  );
  // #file= 付きは済みにしない（残りのファイルを取りに戻れるように）。送ったタブ自身は閉じない
  await waitFor(() => !!local().done);
  assert.deepEqual(Object.keys(local().done), ['AbC123']);
  await sleep(2000);
  assert.deepEqual(
    chrome._state.tabs.map((t) => t.id),
    [7],
  );
});

test('「送れたらタブを閉じる」：送れたら少しあとに送ったタブを閉じ、「最近閉じたタブ」に残す', async () => {
  assert.deepEqual(await send({ urls: [PAGE], closeTab: true }), { ok: true });
  assert.equal(chrome._state.tabs.length, 1);
  await waitFor(() => chrome._state.tabs.length === 0 && !!local().log?.length);
  assert.deepEqual(
    { ...local().log[0], at: 0 },
    { url: PAGE, contentId: 'AbC123', title: 'AbC123 · Gofile', reason: 'sent', at: 0 },
  );
});

// JD2 の応答を待つ間（最長 60 秒）と、知らせを見せている間に、タブの様子が変わることがある
for (const [name, change] of [
  ['別のサイトへ移動した', { url: 'https://example.com/' }],
  ['別のサイトへ移り始めた', { pendingUrl: 'https://example.com/' }],
  ['別のコンテンツへ移動した', { url: 'https://gofile.io/d/Other1' }],
  ['ピン留めした', { pinned: true }],
] as const) {
  test(`「送れたらタブを閉じる」：JD2 の応答を待つ間に${name}タブは閉じない`, async () => {
    let open!: () => void;
    jd.flashgotGate = new Promise((r) => {
      open = r;
    });
    const sending = send({ urls: [PAGE], closeTab: true });
    await waitFor(() => jd.flashgot.length === 1);
    Object.assign(chrome._state.tabs[0]!, change);
    open();
    assert.deepEqual(await sending, { ok: true });
    await sleep(3000);
    assert.equal(chrome._state.tabs.length, 1);
    assert.equal(local().log, undefined);
  });
}

test('「送れたらタブを閉じる」：送れたあと、閉じるまでの間に移動したタブも閉じない', async () => {
  assert.deepEqual(await send({ urls: [PAGE], closeTab: true }), { ok: true });
  chrome._state.tabs[0]!.url = 'https://example.com/';
  await sleep(3000);
  assert.equal(chrome._state.tabs.length, 1);
});

test('保存先は、設定にあるものか空だけを受け付ける（ページから届いたほかのフォルダには送らない）', async () => {
  chrome.storage.sync.data.cnlDirs = ['D:\\dl', '/dl'];
  for (const dir of ['C:\\Windows', 'D:\\dl\\..\\x', 'D:\\dl\\<jd:packagename>']) {
    assert.match((await send({ urls: [PAGE], dir })).error, /保存先.*設定にありません/, dir);
  }
  assert.equal(jd.flashgot.length, 0);
  assert.equal(local().unsent, undefined);
  for (const dir of ['/dl', '', undefined]) assert.deepEqual(await send({ urls: [PAGE], dir }), { ok: true });
  assert.deepEqual(
    jd.flashgot.map((b) => b.get('dir')),
    ['/dl/<jd:packagename>', null, null],
  );
});

test('JD2 に接続できない時は未送信に取っておき、自動の送り直しのアラームを掛ける', async () => {
  chrome.storage.sync.data.cnlDirs = ['/dl'];
  jd.cnlOnline = false;
  assert.deepEqual(await send({ urls: [PAGE], password: 'pw', dir: '/dl' }), { queued: true });
  assert.equal(local().unsent.length, 1);
  assert.deepEqual(
    { ...local().unsent[0], id: '', at: 0 },
    { id: '', at: 0, urls: [PAGE], password: 'pw', dir: '/dl', autoStart: false, page: PAGE },
  );
  assert.equal(local().sendHistory, undefined);
  assert.ok(chrome.alarms.names.has('cnlResend'));
  // 同じものをもう一度送っても重ねない
  await send({ urls: [PAGE], password: 'pw', dir: '/dl' });
  assert.equal(local().unsent.length, 1);
});

test('JD2 が断った時は取っておかずに理由を返す', async () => {
  jd.flashgotReply = { status: 200, text: 'failed\n' };
  assert.deepEqual(await send({ urls: [PAGE] }), { error: 'failed' });
  jd.flashgotReply = { status: 500, text: '' };
  assert.deepEqual(await send({ urls: [PAGE] }), { error: 'HTTP 500' });
  assert.equal(local().unsent, undefined);
  assert.equal(local().sendHistory, undefined);
});

// ---- ポップアップと右クリックメニューから送る（sendList）----
const sendList = (text: string, prior?: string, sender?: Record<string, unknown>) =>
  sendMessage(chrome, { type: 'sendList', text, prior }, sender, { timeout: 120_000 });
const sentUrls = () =>
  jd.flashgot.map((b) =>
    b
      .get('urls')!
      .split('\n')
      .map((u) => u.replace('https://gofile.io/d/', '')),
  );

test('ポップアップから送る：設定の保存先（1 行目）と開始方法で送り、履歴に残して済みにする', async () => {
  chrome.storage.sync.data.cnlDirs = ['/dl', '/other'];
  chrome.storage.sync.data.cnlAutoStart = false;
  const r = await sendList('https://gofile.io/d/Pop111\nhello');
  assert.deepEqual(r, { sent: 1, queued: false, skipped: 0, unreadable: 1, autoStart: false });
  assert.deepEqual(sentUrls(), [['Pop111']]);
  assert.equal(jd.flashgot[0]!.get('dir'), '/dl/<jd:packagename>');
  assert.equal(jd.flashgot[0]!.get('autostart'), null);
  assert.equal(jd.flashgot[0]!.get('source'), 'https://gofile.io/');
  assert.equal(local().sendHistory.length, 1);
  await waitFor(() => !!local().done);
  assert.deepEqual(Object.keys(local().done), ['Pop111']);
});

test('ポップアップから送る：前に送ったものがあれば送る前に聞き、選んだとおりに送る', async () => {
  await sendList('gofile.io/d/Old111');
  jd.flashgot.length = 0;
  const text = 'gofile.io/d/Old111\ngofile.io/d/New111';
  assert.deepEqual(await sendList(text), { ask: { total: 2, prior: 1 } });
  assert.equal(jd.flashgot.length, 0);
  assert.deepEqual(await sendList(text, 'skip'), { sent: 1, queued: false, skipped: 1, unreadable: 0, autoStart: true });
  assert.deepEqual(await sendList(text, 'send'), { sent: 2, queued: false, skipped: 0, unreadable: 0, autoStart: true });
  assert.deepEqual(sentUrls(), [['New111'], ['Old111', 'New111']]);
  // 確かめない設定なら、聞かずに送る
  chrome.storage.sync.data.cnlWarnDup = false;
  assert.equal((await sendList(text)).sent, 2);
});

test('ポップアップから送る：JD2 に接続できなければ未送信に取っておく。Gofile のページからは受け付けない', async () => {
  jd.cnlOnline = false;
  assert.equal((await sendList('gofile.io/d/Off111')).queued, true);
  assert.deepEqual(local().unsent[0].urls, ['https://gofile.io/d/Off111']);
  assert.equal(await sendList('gofile.io/d/Bad111', 'send', fromPage), undefined);
  assert.equal(local().unsent.length, 1);
});

// 右クリック。ページに入れた関数のうち、知らせ（toast）に渡した文を集める
async function clickSend(info: Record<string, unknown>, selection = '') {
  const toasts: string[] = [];
  const modes: unknown[] = [];
  chrome._state.executeScript = async (o) => {
    const { func, args = [] } = o as { func: { name: string }; args?: unknown[] };
    if (func.name === 'toastInPage') toasts.push(String(args[0]));
    else modes.push(args[0]);
    return [{ result: selection }];
  };
  await globalThis.handleMenuClick(
    { menuItemId: 'sendGofileLinks', frameId: 0, editable: false, pageUrl: '', ...info } as never,
    { id: 7 } as never,
  );
  await sleep(20);
  return { toast: toasts.at(-1), modes };
}

test('右クリックから送る：リンクの上ならそのリンクを送り、結果をページに知らせる。前に送ったものは飛ばす', async () => {
  const link = { linkUrl: 'https://gofile.io/d/Ctx111' };
  assert.equal((await clickSend(link)).toast, '1 件を JD2 へ送りました');
  assert.match((await clickSend(link)).toast!, /^前に送った 1 件は飛ばしました/);
  assert.deepEqual(sentUrls(), [['Ctx111']]);
});

test('右クリックから送る：続けて 2 回押しても、二重に送らない', async () => {
  const link = { linkUrl: 'https://gofile.io/d/Twice1' };
  await Promise.all([clickSend(link), clickSend(link)]);
  assert.deepEqual(sentUrls(), [['Twice1']]);
});

test('右クリックから送る：選んだ範囲だけを読み、ID だけの語は送らない（ページ全体のリンクは送らない）', async () => {
  const r = await clickSend({ selectionText: 'Mirror1' }, 'https://gofile.io/d/Sel111\nMirror1');
  assert.deepEqual(r.modes, ['selection']);
  assert.equal(r.toast, '1 件を JD2 へ送りました');
  assert.deepEqual(sentUrls(), [['Sel111']]);
  // 入力欄の中の選択は、メニューが渡す文字から読む
  await clickSend({ selectionText: 'gofile.io/d/Inp111' });
  assert.deepEqual(sentUrls().at(-1), ['Inp111']);
  assert.equal((await clickSend({ selectionText: 'なし' })).toast, 'Gofile のリンクは見つかりませんでした');
});

test('ページから届いた頼みは確かめる：Gofile 以外の URL・Gofile 以外のページからは送らない', async () => {
  assert.deepEqual(await send({ urls: ['https://evil.example/d/AbC123'] }), { error: '送れる Gofile の URL ではありません' });
  assert.deepEqual(await send({ urls: [] }), { error: '送れる Gofile の URL ではありません' });
  const other = { tab: { id: 9, url: 'https://evil.example/' }, url: 'https://evil.example/' };
  assert.equal(await send({ urls: [PAGE] }, other), undefined);
  assert.equal(jd.flashgot.length, 0);
});

test('自動の送り直し：JD2 が起動したら古い順に送り、開いている Gofile のタブに知らせる', async () => {
  jd.cnlOnline = false;
  await send({ urls: [PAGE] });
  await send({ urls: ['https://gofile.io/d/Def456'] });
  jd.cnlOnline = true;
  chrome.alarms.onAlarm.emit({ name: 'cnlResend' });
  await waitFor(() => !local().unsent && chrome._state.tabMessages.length > 0);
  assert.deepEqual(
    jd.flashgot.map((b) => b.get('urls')),
    [PAGE, 'https://gofile.io/d/Def456'],
  );
  assert.deepEqual(chrome._state.tabMessages[0], {
    tabId: 7,
    msg: {
      type: 'cnlNotice',
      message: 'JDownloader 2 が起動したので、未送信だった 2 件の URL を JDownloader 2 へ送りました',
      level: 'success',
    },
  });
  assert.equal(local().sendHistory.length, 2);
  // 送るものがなくなったので、アラームを外す
  assert.ok(!chrome.alarms.names.has('cnlResend'));
});

test('自動の送り直し：見ている Gofile のページに届かなければ、通知で知らせる', async () => {
  const resend = async () => {
    chrome._state.notifications.length = 0;
    jd.cnlOnline = false;
    await send({ urls: [PAGE] });
    jd.cnlOnline = true;
    chrome.alarms.onAlarm.emit({ name: 'cnlResend' });
    await waitFor(() => !local().unsent);
    await sleep(200);
    return chrome._state.notifications.map((n) => n.id);
  };
  const original = chrome._state.tabMessage;
  try {
    // ページに届いた（表に出ているタブ）
    chrome._state.tabMessage = async () => undefined;
    assert.deepEqual(await resend(), []);
    // 裏のタブにしか届かない
    chrome._state.tabs[0]!.active = false;
    assert.deepEqual(await resend(), ['resend']);
  } finally {
    chrome._state.tabMessage = original;
  }
});

test('自動の送り直し：JD2 がまだ起動していなければ何もせず、知らせない', async () => {
  jd.cnlOnline = false;
  await send({ urls: [PAGE] });
  chrome.alarms.onAlarm.emit({ name: 'cnlResend' });
  await sleep(500);
  assert.equal(local().unsent.length, 1);
  assert.equal(chrome._state.tabMessages.length, 0);
  assert.ok(chrome.alarms.names.has('cnlResend'));
});

test('送り直して JD2 が断った項目は失敗の印を付けて残し、自動では送らない。手動の「送り直す」では送る', async () => {
  jd.cnlOnline = false;
  await send({ urls: [PAGE] });
  jd.cnlOnline = true;
  jd.flashgotReply = { status: 200, text: 'failed' };
  const r1 = await sendMessage(chrome, { type: 'cnlResend' }, fromPage);
  assert.equal(r1.level, 'error');
  assert.match(r1.message, /残りの 1 件を送れませんでした: failed（JD2 が受け付けなかった項目は自動では送り直しません/);
  assert.equal(local().unsent[0].failed.message, 'failed');
  assert.ok(!chrome.alarms.names.has('cnlResend'));

  jd.flashgot = [];
  chrome.alarms.onAlarm.emit({ name: 'cnlResend' });
  await sleep(300);
  assert.equal(jd.flashgot.length, 0);

  jd.flashgotReply = { status: 200, text: '' };
  const r2 = await sendMessage(chrome, { type: 'cnlResend' }, fromPage);
  assert.deepEqual(r2, { message: '未送信だった 1 件の URL を JDownloader 2 へ送りました', level: 'success' });
  assert.equal(local().unsent, undefined);
});

test('送り直している間は、もう一度の「送り直す」を受け付けない', async () => {
  jd.cnlOnline = false;
  await send({ urls: [PAGE] });
  jd.cnlOnline = true;
  let open!: () => void;
  jd.flashgotGate = new Promise((r) => {
    open = r;
  });
  const first = sendMessage(chrome, { type: 'cnlResend' }, fromPage, { timeout: 120_000 });
  await waitFor(() => jd.flashgot.length === 1);
  const second = await sendMessage(chrome, { type: 'cnlResend' }, fromPage);
  assert.deepEqual(second, { message: '未送信を送り直しているところです。少し待ってください', level: 'warning' });
  open();
  assert.equal((await first).level, 'success');
  assert.equal(jd.flashgot.length, 1);
});

test('未送信の破棄（1 件・すべて）と、送信履歴を消す', async () => {
  jd.cnlOnline = false;
  await send({ urls: [PAGE] });
  await send({ urls: ['https://gofile.io/d/Def456', 'https://gofile.io/d/Ghi789'] });
  const id = local().unsent[0].id;
  assert.deepEqual(await sendMessage(chrome, { type: 'cnlDropUnsent', id }, fromPage), { count: 1 });
  assert.equal(local().unsent.length, 1);
  assert.deepEqual(await sendMessage(chrome, { type: 'cnlClearUnsent' }, fromPage), { count: 2 });
  assert.equal(local().unsent, undefined);
  assert.ok(!chrome.alarms.names.has('cnlResend'));

  jd.cnlOnline = true;
  await send({ urls: [PAGE] });
  assert.equal(local().sendHistory.length, 1);
  await sendMessage(chrome, { type: 'cnlClearHistory' }, fromPage);
  assert.equal(local().sendHistory, undefined);
});

test('ページで入れたパスワードを覚える（Gofile のページからだけ）', async () => {
  await sendMessage(chrome, { type: 'cnlPassword', ids: ['AbC123', 'uuid-1', null], password: 'pw' }, fromPage);
  assert.deepEqual(Object.keys(local().pagePasswords).sort(), ['AbC123', 'uuid-1']);
  assert.equal(local().pagePasswords.AbC123.p, 'pw');
});

test('覚えているパスワードは ID だけで送れる。入れてすぐ送っても渡り、つながらない時は未送信に残る', async () => {
  const remembered = sendMessage(chrome, { type: 'cnlPassword', ids: ['AbC123'], password: 'secret-1' }, fromPage);
  assert.deepEqual(await send({ urls: [PAGE], passwordId: 'AbC123' }), { ok: true });
  await remembered;
  assert.equal(jd.flashgot[0]!.get('dpass'), 'secret-1');

  // 手で入れたものがあればそちら。知らない ID・期限切れは渡さない
  await send({ urls: [PAGE], passwordId: 'AbC123', password: 'typed' });
  assert.equal(jd.flashgot[1]!.get('dpass'), 'typed');
  await send({ urls: [PAGE], passwordId: 'constructor' });
  assert.equal(jd.flashgot[2]!.get('dpass'), null);

  jd.cnlOnline = false;
  assert.deepEqual(await send({ urls: [PAGE], passwordId: 'AbC123' }), { queued: true });
  assert.equal(local().unsent[0].password, 'secret-1');

  jd.cnlOnline = true;
  local().pagePasswords.AbC123.t = Date.now() - 86_400_000;
  await send({ urls: [PAGE], passwordId: 'AbC123' });
  assert.equal(jd.flashgot.at(-1)!.get('dpass'), null);
});

test('ほかの PC の JD2 は、許可をもらうまで呼ばない', async () => {
  chrome.storage.sync.data.cnlUrl = 'http://192.168.1.10:9666';
  const r = await send({ urls: [PAGE] });
  assert.match(r.error, /192\.168\.1\.10:9666 の JD2 を呼ぶ許可がありません/);
  assert.equal(jd.flashgot.length, 0);
  chrome._state.grantedOrigins.add('http://192.168.1.10:9666/*');
  assert.deepEqual(await send({ urls: [PAGE] }), { ok: true });
  // その PC へのリクエストからも Origin を外す
  const rule = chrome.declarativeNetRequest.sessionRules[0] as unknown as { condition: { requestDomains: string[] } };
  assert.ok(rule.condition.requestDomains.includes('192.168.1.10'));
});

test('つながるか確かめる：ページからは設定の接続先、設定の画面からは渡した接続先', async () => {
  assert.deepEqual(await sendMessage(chrome, { type: 'cnlCheck' }, fromPage), { version: '48637' });
  const options = { url: 'chrome-extension://test-extension-id/options.html' };
  assert.deepEqual(await sendMessage(chrome, { type: 'cnlCheck', url: '127.0.0.1:9666' }, options), { version: '48637' });
  jd.cnlOnline = false;
  const r = await sendMessage(chrome, { type: 'cnlCheck' }, fromPage);
  assert.match(r.error, /接続できません/);
});

test('ページの ⚙ で設定の画面を開く', async () => {
  const before = chrome._state.optionsOpened;
  assert.deepEqual(await sendMessage(chrome, { type: 'openOptions' }, fromPage), {});
  assert.equal(chrome._state.optionsOpened, before + 1);
});

test('送信履歴・未送信・パスワードを書くのは send.ts だけ。ブリッジとページの中の画面は storage に書かない', () => {
  const dirs = ['src/background', 'src/entrypoints', 'src/page'];
  const files = dirs.flatMap((d) =>
    fs
      .readdirSync(path.join(root, d), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /\.ts$/.test(f.name))
      .map((f) => path.join(f.parentPath, f.name)),
  );
  const owner = path.join(root, 'src/background/send.ts');
  for (const file of files.filter((f) => f !== owner)) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /storage\.local\.(set|remove)\(\s*(\{\s*)?['"]?(sendHistory|unsent|pagePasswords)\b/, file);
  }
  for (const file of ['src/entrypoints/jd2-bridge.content.ts', 'src/page/jd2-page.ts', 'src/page/bridge-client.ts']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /storage\.(local|sync)\.(set|remove|clear)\b/, file);
  }
});

test('未送信に取ってある URL を手で送れたら、未送信から除く（フォルダ全体を送れたら、その中のファイルも）', async () => {
  jd.online = false;
  await send({ urls: ['https://gofile.io/d/Keep11', 'https://gofile.io/d/Sent11#file=f1'] });
  await send({ urls: ['https://gofile.io/d/Sent11'] });
  assert.equal(local().unsent.length, 2);
  jd.online = true;
  assert.deepEqual(await send({ urls: ['https://gofile.io/d/Sent11'] }), { ok: true });
  await waitFor(() => local().unsent?.length === 1);
  assert.deepEqual(local().unsent[0].urls, ['https://gofile.io/d/Keep11']);
  assert.deepEqual(await send({ urls: ['https://gofile.io/d/Keep11'] }), { ok: true });
  await waitFor(() => local().unsent === undefined);
  assert.equal(chrome.alarms.names.has('cnlResend'), false);
});

test('24 時間たったパスワードは、1 時間ごとの掃除で storage から消す', async () => {
  const now = Date.now();
  const DAY = 86_400_000;
  local().pagePasswords = { Old111: { p: 'secret', t: now - DAY - 1 }, New111: { p: 'fresh', t: now } };
  const entry = { id: 'a', at: now - DAY - 1, urls: [PAGE], password: 'secret', dir: '', autoStart: false, page: PAGE };
  local().unsent = [entry];
  chrome.alarms.onAlarm.emit({ name: 'pruneLog' });
  await waitFor(() => !JSON.stringify(local()).includes('secret'));
  assert.deepEqual(Object.keys(local().pagePasswords), ['New111']);
  assert.deepEqual(local().unsent[0].urls, [PAGE]);

  local().pagePasswords = { Old111: { p: 'secret', t: now - DAY - 1 } };
  chrome.runtime.onStartup.emit();
  await waitFor(() => local().pagePasswords === undefined);
});

test('一度に送れる数を超えたら、そのことが分かる文で断る', async () => {
  const urls = Array.from({ length: 1001 }, (_, i) => `https://gofile.io/d/Many${i}`);
  assert.match((await send({ urls })).error, /1000 件まで.*1001 件/);
});

// ---- リンクの受け口（取りに行く決まりそのもののテストは linkex-jd2-manager の tests/inbox.test.ts）----
test('受け口: 接続先を入れるとアラームを置いてすぐ取りに行き、JD2 へ送って結果を返す。空にするとやめる', async () => {
  chrome._state.notifications.length = 0;
  inbox.results.length = 0;
  inbox.waiting = [
    { id: 'i1', url: 'https://gofile.io/d/Inbox1' },
    { id: 'i2', url: 'https://gofile.io/d/Inbox2#file=f1' },
  ];
  const setUrl = async (inboxUrl: string) => {
    await chrome.storage.sync.set({ inboxUrl });
  };
  await setUrl(INBOX);
  await waitFor(() => inbox.results.length === 2 && chrome._state.notifications.length === 1);
  assert.deepEqual(
    jd.flashgot.map((b) => b.get('urls')),
    ['https://gofile.io/d/Inbox1', 'https://gofile.io/d/Inbox2#file=f1'],
  );
  assert.deepEqual(inbox.results[0], { id: 'i1', ok: true, note: '1 件を JD2 へ送りました' });
  assert.equal(chrome._state.notifications[0]!.title, '受け口に届いたリンク 2 件');
  assert.ok(chrome.alarms.names.has('inbox'));

  // 前に送ったものは飛ばす。JD2 につながらなければ未送信に入る。どちらも受け取れたことにする
  jd.online = false;
  inbox.waiting = [
    { id: 'i3', url: 'https://gofile.io/d/Inbox1' },
    { id: 'i4', url: 'https://gofile.io/d/Inbox4' },
  ];
  chrome.alarms.onAlarm.emit({ name: 'inbox' });
  await waitFor(() => inbox.results.length === 4, 70_000);
  assert.deepEqual(
    inbox.results.slice(2).map((r) => r.ok),
    [true, true],
  );
  assert.equal(local().unsent.length, 1);

  await setUrl('');
  await waitFor(() => !chrome.alarms.names.has('inbox'));
});
