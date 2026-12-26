// 拡張機能を本物の Chromium に入れて、作り物の Gofile ページで動きを確かめる。
// 実行: npm run e2e（読み込むフォルダは EXT_DIR で変えられる）
import {
  test,
  expect,
  allTabs,
  gofileTabUrls,
  storageGet,
  storageSet,
  badgeText,
  buttonText,
  clickButton,
  openPopup,
  openGofile,
} from './fixtures.mjs';
import { startFakeJd2 } from './fake-jd2.mjs';
import { startInbox } from '../../../../tools/link-inbox/e2e-server.mjs';

const logOf = async (sw) => (await storageGet(sw, 'local', 'log')).log ?? [];
// タブを閉じてから履歴に書くまでに少し間があるので、最初の 1 件が出るまで待つ
const firstLog = async (sw) => {
  await expect.poll(async () => (await logOf(sw)).length).toBeGreaterThan(0);
  return (await logOf(sw))[0];
};

test('不存在のタブを閉じ、履歴に「不存在」で残す', async ({ context, sw }) => {
  const page = await openGofile(context, 'Gone1111');
  await page.waitForEvent('close');
  expect(await firstLog(sw)).toMatchObject({ contentId: 'Gone1111', reason: 'notFound', url: 'https://gofile.io/d/Gone1111' });
});

test('重複タブは後から開いた方を閉じ、最初のタブを残す', async ({ context, sw }) => {
  const first = await openGofile(context, 'Dup11111');
  await expect(first).toHaveTitle('Dup11111 folder · Gofile');
  const second = await context.newPage();
  const closed = second.waitForEvent('close');
  await second.goto('https://gofile.io/d/Dup11111?x=1').catch(() => {});
  await closed;
  expect(first.isClosed()).toBe(false);
  expect(await gofileTabUrls(sw)).toEqual(['https://gofile.io/d/Dup11111']);
  expect(await firstLog(sw)).toMatchObject({ contentId: 'Dup11111', reason: 'duplicate' });
});

test('Too many requests のタブは閉じずに、再試行の時刻をタイトルに出す', async ({ context, sw }) => {
  const page = await openGofile(context, 'Busy1111');
  await expect(page).toHaveTitle(/^⏳ \d\d:\d\d:\d\d に再試行 \(1\/5\) · Busy1111$/);
  const { retry } = await storageGet(sw, 'session', 'retry');
  expect(Object.values(retry)).toEqual([expect.objectContaining({ attempt: 1 })]);
  expect(page.isClosed()).toBe(false);
});

test('パスワード待ち: 数えてバッジとポップアップのボタンに出し、入力したら外す', async ({ context, sw, extensionId }) => {
  const page = await openGofile(context, 'Pw111111');
  await expect
    .poll(async () => Object.values((await storageGet(sw, 'session', 'password')).password ?? {}))
    .toEqual(['Pw111111']);
  await expect.poll(() => badgeText(sw)).toBe('1');
  expect(await sw.evaluate(() => chrome.action.getTitle({}))).toBe(
    'JD2 Link Manager\n手を付けたほうがいいタブ：パスワード待ち 1',
  );

  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#gotoPassword')).toBeVisible();
  await expect(popup.locator('#gotoPassword')).toHaveText('パスワード待ちのタブへ移る');

  await page.click('#unlock');
  await expect.poll(async () => Object.values((await storageGet(sw, 'session', 'password')).password ?? {})).toEqual([]);
  await expect.poll(() => badgeText(sw)).toBe('');
  await expect(popup.locator('#gotoPassword')).toBeHidden();
});

// ---- JD2 へ送る（Gofile のページのツールバー）----
// ツールバーの「JD2 へ送る」→ メニューの項目を選ぶ。メニュー・ポップアップ・トーストは作り物の Gofile の画面部品（fake-gofile.mjs）
const sendFromToolbar = async (page, item) => {
  await page.locator('#gtc-jd-bar').getByRole('button', { name: 'JD2 へ送る' }).click();
  await page.locator('#fake-menu button', { hasText: item }).click();
};
const toast = (page, type) => page.locator(`.fake-toast[data-type="${type}"]`).last();
const sentUrls = (jd2) => jd2.flashgot.map((b) => b.get('urls'));

test('JD2 へ送る: 「このフォルダ全体」で送り、履歴に残して済みにし、また開いたら閉じる（JD2 を見届けない設定）', async ({
  context,
  sw,
}) => {
  const jd2 = await startFakeJd2();
  try {
    // 見届けない（手元で動いている本物の JD2 を呼ばないように）。送る先は作り物の JD2
    await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: jd2.url });
    const page = await openGofile(context, 'FmSent11');
    await sendFromToolbar(page, 'このフォルダ全体');
    await expect(toast(page, 'success')).toHaveText('1 件の URL を JDownloader 2 へ送りました。自動でダウンロードを開始します');
    expect(sentUrls(jd2)).toEqual(['https://gofile.io/d/FmSent11']);
    expect(jd2.flashgot[0].get('autostart')).toBe('1');
    expect(jd2.flashgot[0].get('source')).toBe('https://gofile.io/d/FmSent11');
    await expect.poll(async () => Object.keys((await storageGet(sw, 'local', 'done')).done ?? {})).toEqual(['FmSent11']);
    expect((await storageGet(sw, 'local', 'sendHistory')).sendHistory.map((e) => e.url)).toEqual([
      'https://gofile.io/d/FmSent11',
    ]);
    // ツールバーに「送信済み」が出る。送ったタブ自身は閉じない
    await expect(page.locator('#gtc-jd-sent')).toHaveText('送信済み（1 分以内）');
    await page.waitForTimeout(500);
    expect(page.isClosed()).toBe(false);

    // 選択した項目：ファイルは #file=、フォルダは /d/<コード>。
    // ファイルはフォルダ全体を送ったあとなので確かめる（「すべて送る」で 2 件とも送る）
    await page.evaluate(() => window.__fm.state.selection.add('f1').add('s1'));
    await sendFromToolbar(page, '選択した項目（2）');
    const confirm = page.getByRole('dialog', { name: '前に送ったものが含まれています' });
    await expect(confirm).toContainText('フォルダ全体を送っています（1 分以内）');
    await confirm.getByRole('button', { name: 'すべて送る（2 件）' }).click();
    await expect.poll(() => jd2.flashgot.length).toBe(2);
    expect(sentUrls(jd2)[1]).toBe('https://gofile.io/d/FmSent11#file=f1\nhttps://gofile.io/d/Sub111');

    await page.close();
    const again = await context.newPage();
    const closed = again.waitForEvent('close');
    await again.goto('https://gofile.io/d/FmSent11').catch(() => {});
    await closed;
    expect(await firstLog(sw)).toMatchObject({ contentId: 'FmSent11', reason: 'done' });
  } finally {
    await jd2.close();
  }
});

test('JD2 へ送る: 前に送ったものは確かめてから送り、ページで入れたパスワードも渡す', async ({ context, sw }) => {
  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: jd2.url });
    const page = await openGofile(context, 'FmPass11');
    await page.locator('#gtc-jd-bar').waitFor();
    // Gofile のパスワード入力欄から送る（拡張機能はそれを横から読む）
    await page.evaluate(() => {
      const form = document.createElement('form');
      form.dataset.fm = 'password';
      form.setAttribute('onsubmit', 'return false');
      form.innerHTML = '<input name="password" value="secret">';
      document.body.append(form);
      form.requestSubmit();
    });
    await sendFromToolbar(page, 'このフォルダ全体');
    await expect(toast(page, 'success')).toContainText('パスワードも渡しています');
    expect(jd2.flashgot[0].get('dpass')).toBe('secret');
    await expect
      .poll(async () => Object.keys((await storageGet(sw, 'local', 'pagePasswords')).pagePasswords ?? {}))
      .toEqual(['FmPass11']);

    // 2 回目は確かめる。「キャンセル」なら送らない
    await sendFromToolbar(page, 'このフォルダ全体');
    const confirm = page.getByRole('dialog', { name: '前に送ったものが含まれています' });
    await expect(confirm).toContainText('送っています（1 分以内）');
    await confirm.getByRole('button', { name: 'キャンセル' }).click();
    await sendFromToolbar(page, 'このフォルダ全体');
    await page
      .getByRole('dialog', { name: '前に送ったものが含まれています' })
      .getByRole('button', { name: 'もう一度送る' })
      .click();
    await expect.poll(() => jd2.flashgot.length).toBe(2);
  } finally {
    await jd2.close();
  }
});

test('JD2 へ送る: ほかのタブで入れたパスワードの平文は、ページに届かない（送る時は渡る）', async ({ context, sw }) => {
  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: jd2.url, cnlAutoResend: false });
    const at = Date.now();
    await storageSet(sw, 'local', {
      pagePasswords: { FmKnown1: { p: 'plain-secret-1', t: at }, Other11: { p: 'plain-secret-2', t: at } },
      unsent: [
        { id: 'u1', at, urls: ['https://gofile.io/d/Other11'], password: 'plain-secret-3', dir: '', autoStart: false, page: '' },
      ],
    });
    // ブリッジとの口に届いたものを全部控える
    await context.addInitScript(() => {
      const Original = window.MessageChannel;
      window.__seen = [];
      window.MessageChannel = class extends Original {
        constructor() {
          super();
          this.port1.addEventListener('message', (e) => window.__seen.push(JSON.stringify(e.data)));
        }
      };
    });
    const page = await openGofile(context, 'FmKnown1');
    await expect(page.locator('#gtc-jd-pending')).toHaveText('未送信 1');
    await sendFromToolbar(page, 'このフォルダ全体');
    await expect.poll(() => jd2.flashgot.length).toBe(1);
    expect(jd2.flashgot[0].get('dpass')).toBe('plain-secret-1');
    const seen = (await page.evaluate(() => window.__seen)).join('\n');
    expect(seen).toContain('Other11');
    expect(seen).not.toContain('plain-secret');
  } finally {
    await jd2.close();
  }
});

test('JD2 へ送る: つながらない時は未送信に取っておき、一覧の「送り直す」で送る', async ({ context, sw }) => {
  // 9 番のポートには何もいない（つながらない）。自動の送り直しは切っておく（手で送り直す流れを見る）
  await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: 'http://127.0.0.1:9', cnlAutoResend: false });
  const page = await openGofile(context, 'FmUnsent1');
  await sendFromToolbar(page, 'このフォルダ全体');
  await expect(toast(page, 'error')).toContainText('未送信として取っておきました');
  await expect(page.locator('#gtc-jd-pending')).toHaveText('未送信 1');
  expect((await storageGet(sw, 'local', 'done')).done).toBeUndefined();

  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { cnlUrl: jd2.url });
    await page.locator('#gtc-jd-pending').click();
    const list = page.getByRole('dialog', { name: '未送信の URL（1 件）' });
    await expect(list).toContainText('https://gofile.io/d/FmUnsent1');
    await list.getByRole('button', { name: '送り直す' }).click();
    await expect(toast(page, 'success')).toHaveText('未送信だった 1 件の URL を JDownloader 2 へ送りました');
    expect(sentUrls(jd2)).toEqual(['https://gofile.io/d/FmUnsent1']);
    await expect(page.locator('#gtc-jd-pending')).toBeHidden();
    expect((await storageGet(sw, 'local', 'unsent')).unsent).toBeUndefined();
  } finally {
    await jd2.close();
  }
});

test('JD2 へ送る: JD2 が起動したら未送信を自動で送り直し、ページに知らせる', async ({ context, sw }) => {
  await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: 'http://127.0.0.1:9' });
  const page = await openGofile(context, 'FmAuto111');
  await sendFromToolbar(page, 'このフォルダ全体');
  await expect(page.locator('#gtc-jd-pending')).toHaveText('未送信 1');
  const jd2 = await startFakeJd2();
  try {
    // 接続先を変えると、少しあとに 1 回確かめる（読み込んだだけの拡張機能では、アラームを 30 秒より短くできる）
    await storageSet(sw, 'sync', { cnlUrl: jd2.url });
    await expect(toast(page, 'success')).toHaveText(
      'JDownloader 2 が起動したので、未送信だった 1 件の URL を JDownloader 2 へ送りました',
      { timeout: 15_000 },
    );
    expect(sentUrls(jd2)).toEqual(['https://gofile.io/d/FmAuto111']);
    await expect(page.locator('#gtc-jd-pending')).toBeHidden();
  } finally {
    await jd2.close();
  }
});

test('JD2 へ送る: 右クリックメニューの「URL を指定して JD2 へ送る」で、貼った URL を送る', async ({ context, sw }) => {
  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: jd2.url });
    const page = await openGofile(context, 'FmMenu111');
    await page.locator('#gtc-jd-bar').waitFor();
    await sw.evaluate(async () => {
      const [tab] = (await chrome.tabs.query({})).filter((t) => /FmMenu111/.test(t.url));
      await globalThis.handleMenuClick({ menuItemId: 'jd2:urls', frameId: 0 }, tab);
    });
    const form = page.getByRole('dialog', { name: 'URL を指定して JDownloader 2 へ送る' });
    await form.locator('#gtc-urls').fill('「https://gofile.io/d/Aaa111」\nBbb222\nこれは URL ではない');
    await form.getByRole('button', { name: '送る' }).click();
    await expect.poll(() => sentUrls(jd2)).toEqual(['https://gofile.io/d/Aaa111\nhttps://gofile.io/d/Bbb222']);
    await expect(toast(page, 'warning')).toHaveText('URL として読み取れなかった行 1 件は送っていません');
    await expect(form).toBeHidden();
  } finally {
    await jd2.close();
  }
});

test('JD2 につながる時は、JD2 で落とし終えてから済みにし、また開いたら閉じる', async ({ context, sw, extensionId }) => {
  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { jdApiUrl: jd2.url, cnlUrl: jd2.url });
    const link = (uuid, finished) => ({
      uuid,
      url: 'https://gofile.io/d/FmJdWait1',
      finished,
      running: !finished,
      bytesLoaded: finished ? 100 : 10,
      bytesTotal: 100,
      speed: 0,
    });
    jd2.downloads = [link(1, false), link(2, true)];
    const page = await openGofile(context, 'FmJdWait1');
    await sendFromToolbar(page, 'このフォルダ全体');
    // JD2 待ちになり、送った直後に一覧を見る（Origin を外せていないと JD2 に断られて、一覧で見えない）
    await expect.poll(async () => (await storageGet(sw, 'local', 'jdPending')).jdPending?.FmJdWait1?.seenAt).toBeTruthy();
    expect(jd2.rejected).toBe(0);
    expect((await storageGet(sw, 'local', 'done')).done).toBeUndefined();
    const popup = await openPopup(context, extensionId);
    await expect(popup.locator('#jdPending')).toHaveText('JD2 で落とし終えるのを待っている 1 件');
    await popup.close();

    // 落とし終えた。見張りのアラーム（ふだんは 1 分ごと）をすぐ鳴らす（読み込んだだけの拡張機能では 1 分より短くできる）
    jd2.downloads = [link(1, true), link(2, true)];
    await sw.evaluate(() => chrome.alarms.create('jdWatch', { when: Date.now() }));
    await expect.poll(async () => Object.keys((await storageGet(sw, 'local', 'done')).done ?? {})).toEqual(['FmJdWait1']);
    expect((await storageGet(sw, 'local', 'jdPending')).jdPending).toBeUndefined();

    await page.close();
    const again = await context.newPage();
    const closed = again.waitForEvent('close');
    await again.goto('https://gofile.io/d/FmJdWait1').catch(() => {});
    await closed;
    expect(await firstLog(sw)).toMatchObject({ contentId: 'FmJdWait1', reason: 'done' });
  } finally {
    await jd2.close();
  }
});

test('済みのコンテンツへ、ページの中で移っただけのタブは閉じない', async ({ context, sw }) => {
  await storageSet(sw, 'local', { done: { Done1111: Date.now() } });
  const page = await openGofile(context, 'Here1111');
  await page.evaluate(() => history.pushState({}, '', '/d/Done1111'));
  await expect.poll(async () => (await storageGet(sw, 'session', 'allowDone')).allowDone?.length).toBe(1);
  expect(page.isClosed()).toBe(false);
  // 新しく開いたタブは、これまでどおり閉じる
  const again = await context.newPage();
  const closed = again.waitForEvent('close');
  await again.goto('https://gofile.io/d/Done1111').catch(() => {});
  await closed;
  expect(page.isClosed()).toBe(false);
});

test('ポップアップ: 貼った URL を数え、開いているものを飛ばして残りを開く', async ({ context, sw, extensionId }) => {
  const open = await openGofile(context, 'Open1111');
  await expect(open).toHaveTitle('Open1111 folder · Gofile');
  const popup = await openPopup(context, extensionId);
  await popup.click('#openBox > summary');
  await popup.fill(
    '#openText',
    ['https://gofile.io/d/Open1111', 'New11111', 'これ gofile.io/d/New22222 です', 'hello'].join('\n'),
  );
  await expect(popup.locator('#openCount')).toHaveText('3 件・読み取れない行 1');
  await popup.click('#openGo');
  await expect(popup.locator('#openResult')).toHaveText(
    '2 件を待ち行列に入れました。飛ばした分：開いている 1。読み取れなかった行 1 件',
  );
  await expect
    .poll(() => gofileTabUrls(sw), { timeout: 10_000 })
    .toEqual(['https://gofile.io/d/New11111', 'https://gofile.io/d/New22222', 'https://gofile.io/d/Open1111']);
});

test('ポップアップ: このページから集めて、JD2 へ送る。もう一度送る時は確かめる', async ({ context, sw, extensionId }) => {
  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: jd2.url });
    const page = await openGofile(context, 'Links111');
    await expect(page).toHaveTitle('Links111 · Gofile');
    const tab = (await allTabs(sw)).find((t) => t.url === 'https://gofile.io/d/Links111');
    const popup = await openPopup(context, extensionId);
    // テストのポップアップはタブで開いているので、「今見ているタブ」を Gofile のページに差し替える
    await popup.evaluate((id) => {
      chrome.tabs.query = async () => [{ id }];
    }, tab.id);
    await popup.click('#openBox > summary');
    await popup.click('#collect');
    await expect(popup.locator('#openResult')).toHaveText('2 件のリンクを欄に入れました');
    await expect(popup.locator('#openText')).toHaveValue(
      'https://gofile.io/d/Link1111\nhttps://gofile.io/d/Link2222#file=abc-123',
    );
    await popup.click('#sendGo');
    await expect(popup.locator('#openResult')).toHaveText('2 件を JD2 へ送りました');
    await expect(popup.locator('#openText')).toHaveValue('');
    expect(sentUrls(jd2)).toEqual(['https://gofile.io/d/Link1111\nhttps://gofile.io/d/Link2222#file=abc-123']);

    await popup.fill('#openText', 'gofile.io/d/Link1111\ngofile.io/d/Fresh111');
    await popup.click('#sendGo');
    await expect(popup.locator('#openResult')).toHaveText('2 件のうち 1 件は、前に JD2 へ送っています');
    await popup.getByRole('button', { name: '前に送っていない 1 件だけ送る' }).click();
    await expect(popup.locator('#openResult')).toHaveText('1 件を JD2 へ送りました。前に送った 1 件は飛ばしました');
    await expect(popup.locator('#sendAsk')).toBeHidden();
    expect(sentUrls(jd2).at(-1)).toBe('https://gofile.io/d/Fresh111');
  } finally {
    await jd2.close();
  }
});

test('ポップアップ: 対応サイトのページでは、そのページを 1 回押すだけで JD2 へ送れる', async ({ context, sw, extensionId }) => {
  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { jdApiUrl: jd2.url, cnlUrl: jd2.url });
    // アルバムの中のファイルは、JD2 の一覧にアルバムの URL で入る。1 つは JD2 で失敗している
    const file = { url: 'https://bunkr.si/a/Alb111', bytesTotal: 100, speed: 0 };
    jd2.downloads = [
      { ...file, uuid: 1, finished: true, bytesLoaded: 100, statusIconKey: 'true' },
      { ...file, uuid: 2, finished: false, bytesLoaded: 10, statusIconKey: 'false' },
    ];
    const popup = await context.newPage();
    await popup.addInitScript(() => {
      chrome.tabs.query = async () => [{ id: 1, url: 'https://bunkr.si/a/Alb111?page=2', title: '夏の写真 | Bunkr' }];
    });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#pageName')).toHaveText('夏の写真');
    await expect(popup.locator('#pageMeta')).toHaveText('bunkr.si');
    await expect(popup.locator('#pageButton')).not.toBeChecked();
    await popup.click('#pageSend');
    await expect(popup.locator('#pageResult')).toHaveText('1 件を JD2 へ送りました');
    await expect(popup.locator('#pageMeta')).toHaveText('bunkr.si · 送信済み（1 分以内）');
    expect(sentUrls(jd2)).toEqual(['https://bunkr.si/a/Alb111?page=2']);
    await popup.click('#pageSend');
    await expect(popup.locator('#pageSend')).toHaveText('もう一度送る');
    expect(jd2.flashgot).toHaveLength(1);

    // JD2 待ちの一覧では、そのページを開ける。失敗しても「済みにする」は出さない（済みがないため）
    await expect(popup.locator('#jdPending')).toHaveText('JD2 で落とし終えるのを待っている 1 件（失敗あり 1 件）');
    await popup.click('#jdPending');
    await expect(popup.locator('#jdList a')).toHaveAttribute('href', 'https://bunkr.si/a/Alb111');
    await expect(popup.locator('#jdList button')).toHaveText(['もう一度送る', '消す']);
    if (process.env.SHOT) await popup.screenshot({ path: process.env.SHOT });
  } finally {
    await jd2.close();
  }
});

test('ポップアップ: 対応サイトの URL も送れる。サイトごとに外せて、「開く」では Gofile だけを開いて残りを欄に残す', async ({
  context,
  sw,
  extensionId,
}) => {
  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { jdApiUrl: jd2.url, cnlUrl: jd2.url });
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await options.click('#sitesRefresh');
    await expect(options.locator('#sitesResult')).toHaveText(/^12\d サイト（1 分以内に取得）$/);
    await options.close();

    const popup = await openPopup(context, extensionId);
    await popup.click('#openBox > summary');
    await popup.fill(
      '#openText',
      'https://bunkr.si/a/Alb111\nhttps://pixeldrain.com/u/Pix1 https://pixeldra.in/u/Pix2\ngofile.io/d/Open1111\nhttps://example.com/',
    );
    await expect(popup.locator('#openCount')).toHaveText('4 件（うち Gofile 1）・読み取れない行 1');
    await expect(popup.locator('#siteChips .chip')).toHaveText(['bunkr.si 1 ×', 'pixeldrain.com 2 ×', 'gofile.io 1 ×']);
    if (process.env.SHOT_LIST) await popup.screenshot({ path: process.env.SHOT_LIST });
    await popup.getByRole('button', { name: 'bunkr.si 1 ×' }).click();
    await popup.click('#openGo');
    await expect(popup.locator('#openResult')).toHaveText('1 件を待ち行列に入れました');
    await expect(popup.locator('#openText')).toHaveValue('https://pixeldrain.com/u/Pix1\nhttps://pixeldra.in/u/Pix2');
    await popup.click('#sendGo');
    await expect(popup.locator('#openResult')).toHaveText('2 件を JD2 へ送りました');
    expect(sentUrls(jd2)).toEqual(['https://pixeldrain.com/u/Pix1\nhttps://pixeldra.in/u/Pix2']);
  } finally {
    await jd2.close();
  }
});

test('ポップアップ: 未送信を、Gofile のページを開かなくても送り直せる', async ({ context, sw, extensionId }) => {
  const jd2 = await startFakeJd2();
  try {
    await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: 'http://127.0.0.1:9', cnlAutoResend: false });
    const popup = await openPopup(context, extensionId);
    await popup.click('#openBox > summary');
    await popup.fill('#openText', 'https://bunkr.si/a/Off111');
    await popup.click('#sendGo');
    await expect(popup.locator('#unsentText')).toHaveText('未送信 1 件');
    await storageSet(sw, 'sync', { cnlUrl: jd2.url });
    await popup.click('#unsentResend');
    await expect(popup.locator('#unsent')).toBeHidden();
    expect(sentUrls(jd2)).toEqual(['https://bunkr.si/a/Off111']);
  } finally {
    await jd2.close();
  }
});

test.describe('ページの中のボタン', () => {
  test('許可していないサイトのページには出さない', async ({ context }) => {
    const page = await context.newPage();
    await page.goto('https://bunkr.si/a/Alb111');
    await page.waitForTimeout(1000);
    expect(await buttonText(page)).toBeNull();
  });

  test.describe('許可したサイト', () => {
    test.use({ grant: ['https://*.bunkr.si/*'] });

    test('1 回押すと送る。もう一度送る時は確かめ、ページのスクリプトからは押せない', async ({ context, sw }) => {
      const jd2 = await startFakeJd2();
      try {
        await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: jd2.url });
        const page = await context.newPage();
        await page.goto('https://bunkr.si/a/Alb111');
        await expect.poll(() => buttonText(page)).toBe('JD2 へ送る');
        if (process.env.SHOT_BUTTON) await page.screenshot({ path: process.env.SHOT_BUTTON });
        await page.evaluate(() => {
          const host = document.getElementById('jd2-link-manager-button');
          host.click();
          host.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
          return host.shadowRoot;
        });
        await page.waitForTimeout(300);
        expect(jd2.flashgot).toHaveLength(0);

        await clickButton(page);
        await expect.poll(() => buttonText(page)).toBe('1 件を JD2 へ送りました');
        expect(sentUrls(jd2)).toEqual(['https://bunkr.si/a/Alb111']);
        await expect.poll(() => buttonText(page), { timeout: 10_000 }).toBe('JD2 へ送信済み（1 分以内）');
        await clickButton(page);
        await expect.poll(() => buttonText(page)).toBe('前に送っています。もう一度押すと送ります');
        expect(jd2.flashgot).toHaveLength(1);
        await clickButton(page);
        await expect.poll(() => jd2.flashgot.length).toBe(2);
      } finally {
        await jd2.close();
      }
    });

    test('ページの中で移ったら合わせて出し消しし、× を 2 回押すと、そのサイトでは出さない', async ({ context, sw }) => {
      const page = await context.newPage();
      await page.goto('https://bunkr.si/');
      await page.waitForTimeout(500);
      expect(await buttonText(page)).toBeNull();
      await page.evaluate(() => history.pushState(null, '', '/a/Alb222'));
      await expect.poll(() => buttonText(page)).toBe('JD2 へ送る');
      await page.evaluate(() => history.pushState(null, '', '/'));
      await expect.poll(() => buttonText(page)).toBeNull();
      await page.evaluate(() => history.pushState(null, '', '/a/Alb333'));
      await expect.poll(() => buttonText(page)).toBe('JD2 へ送る');

      await clickButton(page, 'hide');
      await expect.poll(() => buttonText(page)).toBe('もう一度 × を押すと、bunkr.si では出しません');
      await clickButton(page, 'hide');
      await expect.poll(() => buttonText(page)).toBeNull();
      await expect.poll(async () => (await storageGet(sw, 'sync', 'buttonHidden')).buttonHidden).toEqual(['bunkr.si']);
      await page.goto('https://bunkr.si/a/Alb444');
      await page.waitForTimeout(700);
      expect(await buttonText(page)).toBeNull();
    });
  });
});

test('右クリック: メニューがすべて作れている（ブラウザが受け付けない形のページの指定がない）', async ({ sw }) => {
  const missing = () =>
    sw.evaluate(async () => {
      const names = ['openGofileLinks', 'sendGofileLinks', 'sendPage', 'jd2'];
      const has = (id) => new Promise((r) => chrome.contextMenus.update(id, {}, () => r(!chrome.runtime.lastError)));
      const found = await Promise.all(names.map(has));
      return names.filter((_, i) => !found[i]);
    });
  // 入れた直後は、まだ作っている途中のことがある
  await expect.poll(missing).toEqual([]);
});

test('ポップアップ: 履歴は 2 回押すと消える', async ({ context, sw, extensionId }) => {
  const at = Date.now();
  await storageSet(sw, 'local', {
    log: [
      { url: 'https://gofile.io/d/Old11111', contentId: 'Old11111', title: 'Old one · Gofile', reason: 'duplicate', at },
      { url: 'https://gofile.io/d/Old22222', contentId: 'Old22222', title: '', reason: 'notFound', at },
    ],
  });
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#log li.item')).toHaveCount(2);
  await expect(popup.locator('#log li.item').first()).toContainText('Old one');
  await popup.click('#clear');
  await expect(popup.locator('#clear')).toHaveText('もう一度押すと消します');
  expect(await logOf(sw)).toHaveLength(2);
  await popup.click('#clear');
  await expect(popup.locator('#log li.empty')).toHaveText('まだ閉じたタブはありません');
  expect(await logOf(sw)).toEqual([]);
});

test('ポップアップ: ↻ で開き直すと、タブを開いて履歴から外す', async ({ context, sw, extensionId }) => {
  await storageSet(sw, 'local', {
    log: [
      {
        url: 'https://gofile.io/d/Back1111',
        contentId: 'Back1111',
        title: 'Back folder · Gofile',
        reason: 'notFound',
        at: Date.now(),
      },
    ],
  });
  const popup = await openPopup(context, extensionId);
  await popup.click('#log .reopen');
  await expect.poll(() => gofileTabUrls(sw)).toEqual(['https://gofile.io/d/Back1111']);
  await expect.poll(() => logOf(sw)).toEqual([]);
});

test('手動整理: 自動処理をオフにしていても、不存在のタブをページの中身で確かめて閉じる', async ({ context, sw, extensionId }) => {
  await storageSet(sw, 'sync', { autoNotFound: false });
  const gone = await openGofile(context, 'Gone2222');
  await expect(gone).toHaveTitle('Content not found · Gofile');
  await gone.waitForTimeout(800);
  expect(gone.isClosed()).toBe(false);

  const popup = await openPopup(context, extensionId);
  const closed = gone.waitForEvent('close');
  await popup.click('#scan');
  await closed;
  await expect(popup.locator('#result')).toContainText('重複 0 件・不存在 1 件');
  expect(await firstLog(sw)).toMatchObject({ contentId: 'Gone2222', reason: 'notFound' });
});

test('右クリック: ページの Gofile リンクをまとめて開く（ほかのサイトのリンクは開かない）', async ({ context, sw }) => {
  const page = await openGofile(context, 'Links111');
  await expect(page).toHaveTitle('Links111 · Gofile');
  const tab = (await allTabs(sw)).find((t) => t.url === 'https://gofile.io/d/Links111');
  const r = await sw.evaluate(
    (tabId) => self.handleMenuClick({ menuItemId: 'openGofileLinks', frameId: 0 }, { id: tabId }),
    tab.id,
  );
  expect(r).toMatchObject({ queued: 2, skipped: { open: 0, queued: 0, notFound: 0, done: 0, full: 0 } });
  // 結果は右クリックしたページの右下に出す
  await expect(page.locator('#gofile-jd2-manager-toast [role=status]')).toHaveText(
    'JD2 Link Manager：2 件を待ち行列に入れました',
  );
  await expect
    .poll(() => gofileTabUrls(sw), { timeout: 10_000 })
    .toEqual(['https://gofile.io/d/Link1111', 'https://gofile.io/d/Link2222#file=abc-123', 'https://gofile.io/d/Links111']);
});

test('設定の画面: 済みの記録を書き出し、読み込みで別のプロファイルに足せる', async ({ context, sw, extensionId }) => {
  await storageSet(sw, 'local', { done: { Aaa11111: 1_700_000_000_000, Bbb22222: 1_700_000_000_500 } });
  // ポップアップの歯車から開く
  const popup = await openPopup(context, extensionId);
  const [options] = await Promise.all([context.waitForEvent('page'), popup.click('#openOptions')]);
  await options.waitForLoadState();
  expect(options.url()).toBe(`chrome-extension://${extensionId}/options.html`);
  await expect(options.locator('#doneDesc')).toHaveText(/^2 件。/);
  const [download] = await Promise.all([options.waitForEvent('download'), options.click('#exportDone')]);
  expect(download.suggestedFilename()).toMatch(/^gofile-jd2-manager-done-\d{8}\.json$/);
  const fs = await import('node:fs/promises');
  const file = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
  expect(file).toMatchObject({ format: 'gofile-jd2-manager/done', version: 1, count: 2 });

  // 別の環境のつもりで記録を入れ替え、書き出したファイルを読み込む（件数の表示も storage の変化で変わる）
  await storageSet(sw, 'local', { done: { Bbb22222: 1_800_000_000_000, Ccc33333: 1 } });
  await options.setInputFiles('#file', {
    name: 'done.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(options.locator('#preview')).toHaveText('2 件の記録があります');
  await options.click('#go');
  await expect(options.locator('#result')).toHaveText('1 件を足し、0 件の時刻を新しくしました。記録は全部で 3 件です。');
  await expect(options.locator('#doneDesc')).toHaveText(/^3 件。/);
  expect((await storageGet(sw, 'local', 'done')).done).toEqual({
    Aaa11111: 1_700_000_000_000,
    Bbb22222: 1_800_000_000_000,
    Ccc33333: 1,
  });

  // 違う形のファイルは読み込まない
  await options.setInputFiles('#file', {
    name: 'x.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"format":"other"}'),
  });
  await expect(options.locator('#preview')).toHaveText(/済みの記録のファイルではありません/);
  await expect(options.locator('#go')).toBeDisabled();

  // 記録を消す（2 回押す）
  await options.click('#clearDone');
  await options.click('#clearDone');
  await expect(options.locator('#doneDesc')).toHaveText(/^0 件。/);
  expect((await storageGet(sw, 'local', 'done')).done).toBeUndefined();
});

test('設定の画面: 履歴の保存期間を変えると、開いているポップアップの履歴も合わせる', async ({ context, sw, extensionId }) => {
  const day = 86_400_000;
  await storageSet(sw, 'local', {
    log: [
      {
        url: 'https://gofile.io/d/New11111',
        contentId: 'New11111',
        title: 'New · Gofile',
        reason: 'duplicate',
        at: Date.now() - day / 2,
      },
      {
        url: 'https://gofile.io/d/Old11111',
        contentId: 'Old11111',
        title: 'Old · Gofile',
        reason: 'duplicate',
        at: Date.now() - 2 * day,
      },
    ],
  });
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#log li.item')).toHaveCount(2);
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.locator('#retentionDays')).toHaveValue('7');
  await options.selectOption('#retentionDays', '1');
  await expect(popup.locator('#log li.item')).toHaveCount(1);
  expect((await storageGet(sw, 'sync', 'retentionDays')).retentionDays).toBe(1);
});

test('ポップアップ: たたんだ欄は一度に 1 つだけ開き、開き具合を覚えている', async ({ context, extensionId }) => {
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#auto')).not.toHaveAttribute('open');
  await popup.click('#auto > summary');
  // 開いた時の toggle イベントで覚える（イベントは少しあとに届く）
  await popup.waitForFunction(() => localStorage.getItem('open:auto') === '1');
  await popup.reload();
  await expect(popup.locator('#auto')).toHaveAttribute('open');
  await expect(popup.locator('#openBox')).not.toHaveAttribute('open');
  // もう片方を開くと、開いていたほうは閉じる
  await popup.click('#openBox > summary');
  await expect(popup.locator('#auto')).not.toHaveAttribute('open');
  await popup.waitForFunction(() => localStorage.getItem('open:auto') === '0' && localStorage.getItem('open:openBox') === '1');
});

// Chrome のポップアップは高さ 600px まで。超えると全体にスクロールが出て、下の操作が隠れる
test('ポップアップ: どの欄を開いても高さが 600px に収まる', async ({ context, sw, extensionId }) => {
  await storageSet(sw, 'local', {
    log: Array.from({ length: 30 }, (_, i) => ({
      url: `https://gofile.io/d/Many${i}`,
      contentId: `Many${i}`,
      title: `Many ${i} · Gofile`,
      reason: 'notFound',
      at: Date.now() - i * 1000,
    })),
  });
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 900 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#log li.item')).toHaveCount(30);
  const height = () => popup.evaluate(() => document.body.scrollHeight);
  // 自動処理の欄が中でスクロールしているか
  const autoScrolls = () =>
    popup.evaluate(() => {
      const a = document.querySelector('#auto');
      return a.scrollHeight > a.clientHeight;
    });
  expect(await height()).toBeLessThanOrEqual(600);
  await popup.click('#auto > summary');
  expect(await height()).toBeLessThanOrEqual(600);
  expect(await autoScrolls()).toBe(false); // ふだんは欄の中もスクロールせずに全部見える
  // 再試行の中止とパスワード待ちのボタン、2 行の結果が出ている時（いちばん高い時）
  await popup.evaluate(() => {
    for (const id of ['retryGaveUp', 'gotoPassword']) {
      const b = document.getElementById(id);
      b.hidden = false;
      b.textContent = 'ボタン';
    }
    // 待ち行列の行も出ている時
    document.getElementById('queue').hidden = false;
    document.getElementById('queueState').textContent = '待っています';
    document.getElementById('queueText').textContent = '残り 1999 件 · 上限 20 タブ';
    document.getElementById('queueToggle').textContent = '一時停止';
    document.getElementById('result').textContent =
      '前回の整理（たった今）：重複 0 件・不存在 1 件を閉じました。確認できなかった 3 件はそのままです';
  });
  expect(await height()).toBeLessThanOrEqual(600);
  await popup.click('#openBox > summary');
  expect(await height()).toBeLessThanOrEqual(600);
  // 前に送ったものを確かめるボタンが出ている時
  await popup.evaluate(() => {
    document.getElementById('openResult').textContent = '2 件のうち 1 件は、前に JD2 へ送っています';
    document.getElementById('sendAsk').hidden = false;
  });
  expect(await height()).toBeLessThanOrEqual(600);
  await popup.click('#openBox > summary');
  expect(await height()).toBeLessThanOrEqual(600);
  // JD2 待ちの一覧と、見届けずに済みにした知らせも出ている時
  await storageSet(sw, 'local', {
    unwatched: 12,
    jdPending: Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`Wait${i}`, { sentAt: Date.now() - i * 60_000, links: {}, state: 'active' }]),
    ),
    jdDropped: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`Drop${i}`, { why: 'notSeen', at: Date.now() - i }])),
  });
  await expect(popup.locator('#unwatched')).toBeVisible();
  expect(await height()).toBeLessThanOrEqual(600);
  await popup.evaluate(() => {
    document.getElementById('pageCard').hidden = false;
    document.getElementById('pageName').textContent = 'とても長いアルバムの名前'.repeat(5);
    document.getElementById('pageMeta').textContent = 'bunkr.si · 送信済み（3 日前）';
    document.getElementById('pageResult').textContent = '前に JD2 へ送っています。もう一度送る時は、ボタンを押してください';
    document.getElementById('unsent').hidden = false;
    document.getElementById('unsentText').textContent = '未送信 12 件（JD2 が受け付けなかった 3 件）';
  });
  expect(await height()).toBeLessThanOrEqual(600);
  await popup.click('#openBox > summary');
  await popup.fill('#openText', 'https://bunkr.si/a/Alb111\ngofile.io/d/Open1111');
  await expect(popup.locator('#siteChips')).toBeVisible();
  expect(await height()).toBeLessThanOrEqual(600);
  await popup.click('#jdPending');
  await expect(popup.locator('#jdList li.item')).toHaveCount(25);
  await popup.evaluate(() => {
    document.getElementById('jdResult').textContent =
      '送れませんでした: JD2 が応答しません。JD2 の画面に確認が出ていないか見てください';
  });
  expect(await height()).toBeLessThanOrEqual(600);
});

test('ポップアップ: JD2 待ちの一覧に様子を出し、失敗を上に並べる。見届けずに済みにした数も出す', async ({
  context,
  sw,
  extensionId,
}) => {
  const now = Date.now();
  await storageSet(sw, 'local', {
    unwatched: 2,
    jdPending: {
      Act111: { sentAt: now - 3_600_000, links: {}, state: 'active', name: '落としているフォルダ' },
      Fail11: { sentAt: now - 60_000, links: {}, state: 'failed', failNoticed: true, name: '失敗したフォルダ' },
      Look11: { sentAt: now, links: {} },
    },
  });
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#jdPending')).toHaveText('JD2 で落とし終えるのを待っている 3 件（失敗あり 1 件）');
  await expect(popup.locator('#unwatchedText')).toHaveText('JD2 につながらず、2 件を見届けずに「済み」にしました');
  await popup.click('#jdPending');
  await expect(popup.locator('#jdList .tag')).toHaveText(['失敗あり', '落とし中', '確認中']);
  await expect(popup.locator('#jdList a')).toHaveText(['失敗したフォルダ', '落としているフォルダ', 'Look11']);
  await expect(popup.locator('#jdList a').first()).toHaveAttribute('href', 'https://gofile.io/d/Fail11');
  await expect(popup.locator('.history')).toBeHidden();
  if (process.env.SHOT) await popup.screenshot({ path: process.env.SHOT });
  // 見届けない設定にしてあれば、出さない
  await storageSet(sw, 'sync', { jdApiUrl: '' });
  await popup.reload();
  await expect(popup.locator('#jdBox')).toBeVisible();
  await expect(popup.locator('#unwatched')).toBeHidden();
});

test('ポップアップ: 確かめられなかったものを理由つきで出し、もう一度送る・済みにする・消すで 1 件ずつ片付ける', async ({
  context,
  sw,
  extensionId,
}) => {
  const jd2 = await startFakeJd2();
  try {
    const now = Date.now();
    await storageSet(sw, 'sync', { jdApiUrl: jd2.url, cnlUrl: jd2.url });
    await storageSet(sw, 'local', {
      jdPending: { Act111: { sentAt: now, links: {}, state: 'active' } },
      jdDropped: {
        Lost11: { why: 'notSeen', at: now, name: '出てこないフォルダ' },
        Gone11: { why: 'gone', at: now - 60_000 },
      },
    });
    const popup = await openPopup(context, extensionId);
    await expect(popup.locator('#jdPending')).toHaveText('JD2 で落とし終えるのを待っている 1 件・確かめられなかった 2 件');
    await popup.click('#jdPending');
    await expect(popup.locator('#jdList .tag')).toHaveText(['未確認', '未確認', '落とし中']);
    await expect(popup.locator('#jdList li').first()).toContainText('10 分たっても');
    if (process.env.SHOT) await popup.screenshot({ path: process.env.SHOT });

    const gone = popup.locator('#jdList li', { hasText: 'Gone11' });
    await gone.getByRole('button', { name: '済みにする' }).click();
    await gone.locator('.armed').click();
    await expect.poll(async () => Object.keys((await storageGet(sw, 'local', 'done')).done ?? {})).toEqual(['Gone11']);
    await expect(popup.locator('#jdList li')).toHaveCount(2);

    await popup.locator('#jdList li', { hasText: '出てこないフォルダ' }).getByRole('button', { name: 'もう一度送る' }).click();
    await expect(popup.locator('#jdResult')).toHaveText('JD2 へ送りました');
    await expect(popup.locator('#jdPending')).toHaveText('JD2 で落とし終えるのを待っている 2 件');

    const wait = popup.locator('#jdList li', { hasText: 'Act111' });
    await wait.getByRole('button', { name: '消す' }).click();
    await wait.locator('.armed').click();
    await expect(popup.locator('#jdList li')).toHaveCount(1);
    expect(Object.keys((await storageGet(sw, 'local', 'done')).done)).toEqual(['Gone11']);
  } finally {
    await jd2.close();
  }
});

test('ポップアップ: 「○分前」を書き換えても、↻ にあてたフォーカスが外れない', async ({ context, sw, extensionId }) => {
  await storageSet(sw, 'local', {
    log: [
      {
        url: 'https://gofile.io/d/Time1111',
        contentId: 'Time1111',
        title: 'Time folder · Gofile',
        reason: 'duplicate',
        at: Date.now() - 2 * 60_000,
      },
    ],
  });
  const popup = await context.newPage();
  await popup.clock.install();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#log .meta')).toHaveText('Time1111 · 2分前');
  await popup.locator('#log .reopen').focus();
  await popup.clock.runFor(61_000);
  await expect(popup.locator('#log .meta')).toHaveText('Time1111 · 3分前');
  await expect(popup.locator('#log .reopen')).toBeFocused();
});

// ---- 待ち行列 ----
const queueOf = async (sw) => (await storageGet(sw, 'local', 'openQueue')).openQueue;

test('待ち行列: Gofile のタブが上限に達している間は待ち、タブを閉じたら次を開く', async ({ context, sw, extensionId }) => {
  const pages = [];
  for (const id of ['Have1111', 'Have2222', 'Have3333', 'Have4444']) pages.push(await openGofile(context, id));
  const popup = await openPopup(context, extensionId);
  await popup.click('#openBox > summary');
  await popup.selectOption('#openLimit', '5');
  await expect.poll(async () => (await storageGet(sw, 'sync', 'openLimit')).openLimit).toBe(5);
  await popup.fill('#openText', ['gofile.io/d/Wait1111', 'gofile.io/d/Wait2222'].join('\n'));
  await popup.click('#openGo');
  await expect(popup.locator('#openResult')).toHaveText('2 件を待ち行列に入れました');
  await expect.poll(() => gofileTabUrls(sw)).toContain('https://gofile.io/d/Wait1111');
  await expect(popup.locator('#queueState')).toHaveText('待っています');
  await expect(popup.locator('#queueText')).toHaveText('残り 1 件 · 上限 5 タブ');
  await popup.waitForTimeout(2000); // 間隔（1.5 秒）を過ぎても開かない
  expect(await gofileTabUrls(sw)).not.toContain('https://gofile.io/d/Wait2222');

  await pages[0].close();
  await expect.poll(() => gofileTabUrls(sw)).toContain('https://gofile.io/d/Wait2222');
  await expect(popup.locator('#queue')).toBeHidden();
  expect(await queueOf(sw)).toBeUndefined();
});

test('待ち行列: ポップアップで一時停止・再開・中止できる', async ({ context, sw, extensionId }) => {
  const items = ['Paus1111', 'Paus2222', 'Paus3333', 'Paus4444'].map((id) => ({ url: `https://gofile.io/d/${id}` }));
  await storageSet(sw, 'session', { queueLive: true });
  await storageSet(sw, 'local', { openQueue: { items, paused: true } });
  const popup = await openPopup(context, extensionId);
  await expect(popup.locator('#queueState')).toHaveText('一時停止中');
  await expect(popup.locator('#queueText')).toHaveText('残り 4 件');
  await popup.waitForTimeout(500);
  expect(await gofileTabUrls(sw)).toEqual([]);

  await popup.click('#queueToggle'); // 再開
  await expect.poll(async () => (await gofileTabUrls(sw)).length).toBeGreaterThan(0);
  await expect(popup.locator('#queueToggle')).toHaveText('一時停止');
  await popup.click('#queueToggle'); // 一時停止
  await expect(popup.locator('#queueState')).toHaveText('一時停止中');
  // 押した時に開いている途中だった 1 件が開き終わるまで待つ（開いた数＋残りの数 = 4 になる）
  const counts = async () => [(await gofileTabUrls(sw)).length, (await queueOf(sw))?.items.length ?? 0];
  await expect
    .poll(async () => {
      const [o, r] = await counts();
      return o > 0 && o + r === 4;
    })
    .toBe(true);
  const before = await counts();
  await popup.waitForTimeout(2000); // 間隔（1.5 秒）を過ぎても、止めた後は開かない
  expect(await counts()).toEqual(before);
  expect(before[1]).toBeGreaterThan(0);

  await popup.click('#queueClear');
  await expect(popup.locator('#queueClear')).toHaveText('もう一度で中止');
  await popup.click('#queueClear');
  await expect(popup.locator('#queue')).toBeHidden();
  expect(await queueOf(sw)).toBeUndefined();
});

test('待ち行列: 履歴の「すべて開く」は待ち行列に入れ、開いた分を履歴から外す', async ({ context, sw, extensionId }) => {
  const at = Date.now();
  await storageSet(sw, 'local', {
    log: [
      { url: 'https://gofile.io/d/Again111', contentId: 'Again111', title: '', reason: 'duplicate', at },
      { url: 'https://gofile.io/d/Again222', contentId: 'Again222', title: '', reason: 'duplicate', at: at - 1 },
    ],
  });
  const popup = await openPopup(context, extensionId);
  await popup.click('#reopenAll');
  await expect
    .poll(() => gofileTabUrls(sw), { timeout: 10_000 })
    .toEqual(['https://gofile.io/d/Again111', 'https://gofile.io/d/Again222']);
  await expect.poll(() => logOf(sw)).toEqual([]);
  await expect(popup.locator('#queue')).toBeHidden();
});

test('受け口に届いたリンクを取りに行き、ページを開かずに JD2 へ送って、結果を受け口に返す', async ({
  context,
  sw,
  extensionId,
}) => {
  const [jd2, inbox] = await Promise.all([startFakeJd2(), startInbox()]);
  try {
    await storageSet(sw, 'sync', { jdApiUrl: '', cnlUrl: jd2.url });
    expect(await inbox.send('https://gofile.io/d/Inbox111 https://bunkr.si/a/Inbox222')).toBe(
      '受け取りました：Gofile 1件・bunkr.si 1件',
    );
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await options.locator('#inboxUrl').fill(inbox.url);
    await options.locator('#inboxCheck').click();
    await expect(options.locator('#inboxResult')).toHaveText('つながりました');

    await expect.poll(() => sentUrls(jd2)).toEqual(['https://gofile.io/d/Inbox111', 'https://bunkr.si/a/Inbox222']);
    await expect
      .poll(() => inbox.status())
      .toMatchObject({
        waiting: [],
        recent: ['bunkr.si', 'Gofile'].map((app) => ({ app, ok: true, note: '1 件を JD2 へ送りました' })),
      });
    expect(await gofileTabUrls(sw)).toEqual([]);
  } finally {
    await Promise.all([jd2.close(), inbox.close()]);
  }
});
