// ポップアップと設定の画面の中だけで済むテスト。1 つの Chromium で続けて動かす
// （テストごとに起動し直すと、CPU のほとんどが起動と終了に使われるため）。
// 前のテストの続きにならないよう、始める前に毎回、開いているページと保存した中身を片付ける（fixtures.mjs の sharedTest）。
//
// ここに入れないもの（extension.spec.mjs に書く。テストごとに新しい Chromium で動かす）:
// - JD2 へ送る・待ち行列・自動の整理など、service worker の裏の処理（見張りやアラーム）で結果が変わるもの
// - 作り物の時計（page.clock）を使うもの（同じ Chromium の全部のページに効き、元に戻せない）
import { sharedTest as test, closeShared, expect, gofileTabUrls, logOf, openPopup, storageGet, storageSet } from './fixtures.mjs';

// 1 つの Chromium を使うので、このファイルの中は同時に動かさない
test.describe.configure({ mode: 'default' });
test.afterAll(closeShared);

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

test('ポップアップ: 履歴の行を押すと、タブを開いて履歴から外す', async ({ context, sw, extensionId }) => {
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
  await expect(options.locator('#result')).toHaveText('1 件を足し、0 件の時刻を新しくしました。記録は全部で 3 件です。');
  await expect(options.locator('#doneDesc')).toHaveText(/^3 件。/);
  expect((await storageGet(sw, 'local', 'done')).done).toEqual({
    Aaa11111: 1_700_000_000_000,
    Bbb22222: 1_800_000_000_000,
    Ccc33333: 1,
  });

  // 違う形のファイルは読み込まない（今の記録はそのまま）
  await options.setInputFiles('#file', {
    name: 'x.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"format":"other"}'),
  });
  await expect(options.locator('#result')).toHaveText(/済みの記録のファイルではありません/);
  await expect(options.locator('#doneDesc')).toHaveText(/^3 件。/);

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

// Chrome のポップアップは高さ 600px まで。たたんだ形ではスクロールせずに全部見え、
// 欄や履歴を開いて超えた分は、ポップアップ全体がスクロールする（箱の中だけがスクロールする所を作らない）
test('ポップアップ: たたんだ形は 600px に収まり、開いた分は箱の中でなく全体がスクロールする', async ({
  context,
  sw,
  extensionId,
}) => {
  await storageSet(sw, 'local', {
    log: Array.from({ length: 30 }, (_, i) => ({
      url: `https://gofile.io/d/Many${i}`,
      contentId: `Many${i}`,
      title: `Many ${i} · Gofile`,
      reason: i % 2 ? 'notFound' : 'duplicate',
      at: Date.now() - i * 1000,
    })),
  });
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 900 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  // 履歴は、初めは最新の 5 件だけ
  await expect(popup.locator('#log li.item')).toHaveCount(5);
  await expect(popup.locator('#logMore')).toHaveText('ほか 25 件を表示');
  const height = () => popup.evaluate(() => document.body.scrollHeight);
  // 自分の中だけでスクロールする箱（文字を入れる欄のほかに、あってはいけない）
  const innerScrolls = () =>
    popup.evaluate(() =>
      [...document.querySelectorAll('body *:not(textarea)')]
        .filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight)
        .map((e) => e.id || e.className),
    );
  expect(await height()).toBeLessThanOrEqual(600);

  // 対応サイトのページを見ている時は、そのページの欄が出る分だけ履歴を減らして収める
  const onSite = await context.newPage();
  await onSite.setViewportSize({ width: 380, height: 900 });
  await onSite.addInitScript(() => {
    chrome.tabs.query = async () => [{ id: 1, url: 'https://bunkr.si/a/Alb111', title: '夏の写真 | Bunkr' }];
  });
  await onSite.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(onSite.locator('#pageCard')).toBeVisible();
  await expect(onSite.locator('#log li.item')).toHaveCount(3);
  expect(await onSite.evaluate(() => document.body.scrollHeight)).toBeLessThanOrEqual(600);
  await onSite.close();

  // 絞り込んでも、続きは押すまで出さない。押すと全部出て、続きの最初の行に移る
  await popup.locator('#logFilters').getByRole('button', { name: '不存在' }).click();
  await expect(popup.locator('#logMore')).toHaveText('ほか 10 件を表示');
  await popup.click('#logMore');
  await expect(popup.locator('#log li.item')).toHaveCount(15);
  await expect(popup.locator('#logMore')).toBeHidden();
  await expect(popup.locator('#log .reopen').nth(5)).toBeFocused();
  expect(await height()).toBeGreaterThan(600);
  expect(await innerScrolls()).toEqual([]);

  // JD2 待ちの一覧と、見届けずに済みにした知らせ、サイトごとの札も出ている時
  await storageSet(sw, 'local', {
    unwatched: 12,
    jdPending: Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`Wait${i}`, { sentAt: Date.now() - i * 60_000, links: {}, state: 'active' }]),
    ),
    jdDropped: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`Drop${i}`, { why: 'notSeen', at: Date.now() - i }])),
  });
  await popup.click('#jdBox > summary');
  await expect(popup.locator('#jdList li.item')).toHaveCount(25);
  expect(await innerScrolls()).toEqual([]);
  await popup.click('#openBox > summary');
  await popup.fill('#openText', 'https://bunkr.si/a/Alb111\ngofile.io/d/Open1111');
  await expect(popup.locator('#siteChips')).toBeVisible();
  expect(await innerScrolls()).toEqual([]);
  // 横にははみ出さない
  expect(await popup.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(380);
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
  // 札にするのは手当てが要るものだけ。ほかの様子は補足の行に書く
  await expect(popup.locator('#jdList .tag')).toHaveText(['失敗あり']);
  await expect(popup.locator('#jdList .meta')).toHaveText([/^Fail11 · /, /^Act111 · 落とし中 · /, /^確認中 · /]);
  await expect(popup.locator('#jdList a')).toHaveText(['失敗したフォルダ', '落としているフォルダ', 'Look11']);
  await expect(popup.locator('#jdList a').first()).toHaveAttribute('href', 'https://gofile.io/d/Fail11');
  if (process.env.SHOT) await popup.screenshot({ path: process.env.SHOT });
  // 見届けない設定にしてあれば、出さない
  await storageSet(sw, 'sync', { jdApiUrl: '' });
  await popup.reload();
  await expect(popup.locator('#jdBox')).toBeVisible();
  await expect(popup.locator('#unwatched')).toBeHidden();
});

test('ポップアップ: JD2 待ちの一覧の様子が変わっても、1 回押した「消す」とフォーカスは元に戻らない', async ({
  context,
  sw,
  extensionId,
}) => {
  const now = Date.now();
  const stay = { sentAt: now - 60_000, links: {}, state: 'active' };
  await storageSet(sw, 'local', {
    jdPending: { Stay11: stay, Act111: { sentAt: now, links: {}, state: 'active' } },
    jdDropped: { Gone11: { why: 'notSeen', at: now } },
  });
  const popup = await openPopup(context, extensionId);
  await popup.click('#jdPending');
  const row = popup.locator('#jdList li', { hasText: 'Act111' });
  const forget = row.getByRole('button', { name: '消す' });
  await forget.click();
  await expect(forget).toHaveText('もう一度で消す');

  // 裏の見張りが様子を書き換え、上の行も片付いた
  await storageSet(sw, 'local', {
    jdPending: { Stay11: stay, Act111: { sentAt: now, links: {}, state: 'held' } },
    jdDropped: {},
  });
  await expect(popup.locator('#jdList li')).toHaveCount(2);
  await expect(row.locator('.tag.warn')).toBeVisible();
  await expect(forget).toHaveText('もう一度で消す');
  await expect(forget).toBeFocused();
  await forget.click();
  await expect(popup.locator('#jdList li')).toHaveCount(1);
  expect(Object.keys((await storageGet(sw, 'local', 'jdPending')).jdPending)).toEqual(['Stay11']);

  // 手当てが要るようになったら、押せるボタンも変わる
  await storageSet(sw, 'local', { jdPending: { Stay11: { ...stay, state: 'failed', failNoticed: true } } });
  await expect(popup.locator('#jdList .tag.danger')).toHaveText('失敗あり');
  await expect(popup.locator('#jdList button')).toHaveText(['もう一度送る', '済みにする', '消す']);
});
