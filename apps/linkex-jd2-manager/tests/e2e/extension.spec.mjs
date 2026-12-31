// ビルドした拡張機能を本物の Chromium に入れ、偽の Linkex と偽の JD2 で、追加から完了までを通す。
// 実行: npm run e2e（読み込むフォルダは EXT_DIR で変えられる）
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startInbox } from '../../../../tools/link-inbox/e2e-server.mjs';
import { EXT_DIR, expect, test } from './fixtures.mjs';

const SHARE_URL = 'https://www.linkex.io/f/share1';
const files = [
  { id: 'a', name: 'a.mp4', size: 1_000, hash: 'hash-a_1000' },
  { id: 'b', name: 'b.mp4', size: 2_000, hash: 'hash-b_2000' },
];

/** 専用ページの欄に共有 URL を入れて「キューに追加」を押す（「追加したら開始する」はオンのまま） */
async function addShare(dashboard) {
  await dashboard.locator('#queue-input').fill(SHARE_URL);
  await dashboard.locator('#queue-add').click();
  await expect(dashboard.locator('#add-result')).toContainText('2件');
}

test('共有 URL を追加すると、裏の埋め込みページで読んで JD2 に渡し、完了まで見届ける', async ({
  context,
  linkex,
  jd2,
  dashboard,
}) => {
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', files);
  await addShare(dashboard);

  await expect.poll(() => jd2.jd.handed.map((h) => h.name).sort()).toEqual(['a.mp4', 'b.mp4']);
  expect(jd2.jd.downloads[0].dir).toBe('C:\\Downloads\\共有のなまえ');
  // Origin を外す決まりが効いている（付いていると JD2 に断られる）
  expect(jd2.rejected()).toBe(0);
  await expect(dashboard.locator('#queue-groups')).toContainText('ダウンロード中');

  jd2.jd.finishAll();
  await expect(dashboard.locator('#engine-message')).toHaveText('すべて終わりました', { timeout: 15_000 });
  await expect(dashboard.locator('#queue-groups')).toContainText('完了 2 / 2');
  // 固定タブは開いていない
  expect(context.pages().filter((p) => p.url().includes('linkex.io'))).toEqual([]);
});

test('転送量が尽きているアカウントから、Web版が覚えている別のアカウントに切り替えて取る', async ({ linkex, jd2, dashboard }) => {
  linkex.addAccount('u1', 'アカウントA', { used: 100, total: 100 });
  linkex.addAccount('u2', 'アカウントB');
  linkex.addShare('share1', '共有のなまえ', files);
  await addShare(dashboard);

  await expect.poll(() => jd2.jd.handed.length, { timeout: 20_000 }).toBe(2);
  expect(jd2.jd.handed.every((h) => h.url.includes('/u2/'))).toBe(true);
  await expect(dashboard.locator('#engine-message')).toContainText('アカウントB');
});

test('共有ページのパネルから追加すると、そのページの中で読んで JD2 に渡す', async ({ context, linkex, jd2, dashboard }) => {
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', files);
  const errors = [];
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  // フォルダや複数の共有の形（前は l2e.click/d/ だった）
  await page.goto('https://www.linkex.io/d/share1');
  const panel = page.locator('#linkex-jd2-panel');
  await panel.getByRole('button', { name: '全部キューに追加' }).click();

  await expect(dashboard.locator('#queue-groups')).toContainText('共有のなまえ');
  await expect.poll(() => jd2.jd.handed.map((h) => h.name).sort()).toEqual(files.map((f) => f.name));
  expect(errors).toEqual([]);
});

test('共有ページの重複は最初のタブだけ残し、追加し終えたタブも閉じて、「タブ整理」から開き直せる', async ({
  context,
  linkex,
  dashboard,
}) => {
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', files);
  await dashboard.evaluate(() => chrome.runtime.sendMessage({ type: 'settings.set', patch: { closeTabAfterAdd: true } }));
  const sharePages = () => context.pages().filter((p) => p.url() === SHARE_URL).length;

  const first = await context.newPage();
  await first.goto(SHARE_URL);
  const second = await context.newPage();
  const closed = second.waitForEvent('close');
  await second.goto(SHARE_URL).catch(() => {});
  await closed;
  expect(first.isClosed()).toBe(false);

  const closedFirst = first.waitForEvent('close');
  await first.locator('#linkex-jd2-panel').getByRole('button', { name: '全部キューに追加' }).click();
  await closedFirst;
  await expect(dashboard.locator('#queue-groups')).toContainText('共有のなまえ');

  await dashboard.getByRole('link', { name: 'タブ整理' }).click();
  const rows = dashboard.locator('#closed-list li');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('追加済み');
  await expect(rows.nth(1)).toContainText('重複');
  await expect(dashboard.locator('#tabs-count')).toHaveText('開いている共有ページ 0・重複 0');
  await rows.nth(0).getByRole('button').click();
  await expect(rows).toHaveCount(1);
  await expect.poll(sharePages).toBe(1);
  await expect(dashboard.locator('#tabs-count')).toHaveText('開いている共有ページ 1・重複 0');
});

/** フォルダのある共有：いちばん上に a.mp4 と b.jpg、「なか」に c.mp4 */
const tree = [
  { id: 'a', name: 'a.mp4', size: 1_000, hash: 'hash-a_1000' },
  { id: 'b', name: 'b.jpg', size: 2 * 1024 ** 2, hash: 'hash-b_2097152' },
  { id: 'd', name: 'なか', size: 0, hash: '', folder: true },
  { id: 'c', name: 'c.mp4', size: 3_000, hash: 'hash-c_3000', parent: 'd' },
];

test('共有ページの「選んで追加」で、絞り込んで選んだファイルだけを追加する', async ({ context, linkex, jd2, dashboard }) => {
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', tree);
  const errors = [];
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(SHARE_URL);
  const panel = page.locator('#linkex-jd2-panel');
  const rows = panel.locator('.item');
  const shown = panel.locator('.item:not([hidden])');
  const count = panel.locator('.pick-count');

  await panel.getByRole('button', { name: '選んで追加' }).click();
  await expect(rows).toHaveCount(3);
  await expect(panel.locator('.share-size')).toContainText('3件');
  await expect(count).toContainText('3 / 3件');

  // 名前・フォルダ名、種類、大きさで絞り込む。件数は表示中のものだけを数える
  const search = panel.getByRole('searchbox');
  await search.fill('なか');
  await expect(shown).toHaveText([/c\.mp4/]);
  await expect(count).toContainText('1 / 1件');
  await search.fill('ないなまえ');
  await expect(panel.locator('.list')).toContainText('一致するファイルはありません');
  await search.press('Escape');
  await expect(shown).toHaveCount(3);
  await panel.locator('.kinds').getByRole('button', { name: '動画' }).click();
  await expect(shown).toHaveCount(2);
  await panel.locator('.kinds').getByRole('button', { name: 'すべて' }).click();
  await panel.locator('.min-size').selectOption({ label: '1MB以上' });
  await expect(shown).toHaveText([/b\.jpg/]);
  await panel.locator('.min-size').selectOption({ label: '大きさを問わない' });

  // すべて外してから a と c だけを選ぶ
  await panel.getByLabel('すべて選択').uncheck();
  await expect(panel.getByRole('button', { name: '選んだファイルを追加' })).toBeDisabled();
  await rows.filter({ hasText: 'a.mp4' }).click();
  await rows.filter({ hasText: 'c.mp4' }).click();
  await expect(count).toContainText('2 / 3件');
  await panel.getByRole('button', { name: '選んだファイルを追加' }).click();
  await expect(panel.locator('.status')).toContainText('2件');
  await expect.poll(() => jd2.jd.handed.map((h) => h.name).sort()).toEqual(['a.mp4', 'c.mp4']);
  expect(jd2.jd.downloads.map((d) => d.dir).sort()).toEqual(['C:\\Downloads\\共有のなまえ', 'C:\\Downloads\\共有のなまえ\\なか']);

  // 一覧は開いたまま。追加した行は選べなくなり、残りは続けて選べる
  await expect(rows.filter({ hasText: 'キューにあり' })).toHaveCount(2);
  await expect(rows.filter({ hasText: 'a.mp4' }).getByRole('checkbox')).toBeDisabled();
  await expect(rows.filter({ hasText: 'b.jpg' }).getByRole('checkbox')).toBeEnabled();
  await expect(count).toContainText('0 / 1件');
  await expect(panel.locator('.progress')).toContainText('0 / 2');

  // 落とし終えたら、行の印と進み具合に出る
  jd2.jd.finishAll();
  await expect(panel.locator('.progress')).toContainText('2 / 2', { timeout: 15_000 });
  await expect(rows.filter({ hasText: '完了' })).toHaveCount(2);
  await panel.getByRole('button', { name: 'やめる' }).click();
  await expect(panel.locator('.list')).toBeHidden();
  await expect(dashboard.locator('#queue-groups')).toContainText('完了 2 / 2');
  expect(errors).toEqual([]);
});

test('共有ページで開いているフォルダの分だけを、選ぶ・全部追加する', async ({ context, linkex, jd2, dashboard }) => {
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', tree);
  const page = await context.newPage();
  await page.goto(SHARE_URL);
  const panel = page.locator('#linkex-jd2-panel');
  await expect(panel.getByRole('button', { name: '全部キューに追加' })).toBeVisible();
  await expect(panel.locator('.folder')).toBeHidden();

  // フォルダを開くと、ページのパンくずに名前が並ぶ
  await page.evaluate(() => {
    const crumbs = document.createElement('div');
    crumbs.id = 'crumbs';
    crumbs.innerHTML = '<span>すべてのファイル</span><i class="icon-breadcrumb_slash"></i><span>なか</span>';
    document.body.append(crumbs);
  });
  await expect(panel.locator('.folder-name')).toHaveText('なか');
  await panel.getByRole('button', { name: 'このフォルダから選ぶ' }).click();
  await expect(panel.locator('.item')).toHaveText([/c\.mp4/]);
  await expect(panel.locator('.folder-name')).toContainText('1件');

  await panel.getByRole('button', { name: 'このフォルダを全部追加' }).click();
  await expect(panel.locator('.list')).toBeHidden();
  await expect.poll(() => jd2.jd.handed.map((h) => h.name)).toEqual(['c.mp4']);
  expect(jd2.jd.downloads[0].dir).toBe('C:\\Downloads\\共有のなまえ\\なか');
  await expect(dashboard.locator('#queue-groups')).toContainText('共有のなまえ');

  await page.evaluate(() => document.getElementById('crumbs').remove());
  await expect(panel.locator('.folder')).toBeHidden();
});

test('裏の埋め込みページが使えないときは、共有ページと固定タブの中で処理して完了まで見届ける', async ({
  context,
  linkex,
  jd2,
  sw,
  dashboard,
}) => {
  // 埋め込みをあきらめるまでの30秒を、共有を読むときと処理を始めるときの2回待つ。埋め込みに「使えるか」を1回聞いたら
  // Service Worker の時計（Date.now）を30秒進めて、聞き直さずにあきらめさせる（ほかの待ち時間の見張りは速めない。
  // 途中で Service Worker が起動し直すと元の速さに戻るので、上限は長いまま）
  test.setTimeout(180_000);
  await sw.evaluate(() => {
    const now = Date.now;
    const send = chrome.runtime.sendMessage;
    let ahead = 0;
    Date.now = () => now() + ahead;
    chrome.runtime.sendMessage = (...args) => {
      if (args[0]?.target === 'linkex-frame' && args[0].body?.kind === 'ping') ahead += 30_000;
      return send.apply(chrome.runtime, args);
    };
  });
  linkex.refuseFrame = true;
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', files);
  const page = await context.newPage();
  await page.goto('https://www.linkex.io/d/share1');
  await page.locator('#linkex-jd2-panel').getByRole('button', { name: '全部キューに追加' }).click();

  await expect.poll(() => jd2.jd.handed.map((h) => h.name).sort(), { timeout: 120_000 }).toEqual(files.map((f) => f.name));
  // 共有はそのページの中で読み、API は固定タブの中で呼んでいる
  expect(await page.evaluate(() => Object.keys(window.__linkexJd2WalkProgress))).toEqual(['share1']);
  const tab = context.pages().find((p) => p.url().includes('/drive/'));
  expect(await tab?.evaluate(() => Object.keys(window.__linkexJd2Page.functions))).toContain('call');

  jd2.jd.finishAll();
  await expect(dashboard.locator('#engine-message')).toHaveText('すべて終わりました', { timeout: 15_000 });
  await expect(dashboard.locator('#queue-groups')).toContainText('完了 2 / 2');
});

test('ポップアップから開始でき、終わった知らせが出る', async ({ context, linkex, dashboard }) => {
  linkex.addAccount('u1', 'アカウントA');
  const errors = [];
  const popup = await context.newPage();
  popup.on('pageerror', (e) => errors.push(String(e)));
  await popup.goto(new URL('popup.html', dashboard.url()).href);
  await expect(popup.locator('#pill')).toHaveText('停止中');
  await popup.locator('#toggle').click();
  // キューが空なので、開始するとすぐ終わる（途中の「動作中」は一瞬なので見ない）
  await expect(popup.locator('body')).toContainText('すべて終わりました');
  expect(errors).toEqual([]);
});

test('JD2 で止まった件・失敗した件だけに絞り込み、止まった件をまとめて再開できる', async ({ linkex, jd2, dashboard }) => {
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', files);
  await addShare(dashboard);
  await expect.poll(() => jd2.jd.downloads.length).toBe(2);
  const stopped = jd2.jd.downloads.find((l) => l.name === 'a.mp4');
  Object.assign(stopped, { skipped: true, running: false, speed: 0 });
  const chip = dashboard.locator('#filters .chip', { hasText: 'JD2で停止中' });
  await expect(chip).toHaveText(/1/, { timeout: 15_000 });
  await chip.click();
  await expect(dashboard.locator('#queue-groups li.item')).toHaveCount(1);
  await expect(dashboard.locator('#queue-groups li.item')).toContainText('a.mp4');

  await dashboard.getByRole('button', { name: '止まっている 1件を再開' }).click();
  await expect(dashboard.locator('#notice-text')).toContainText('1件を再開しました');
  expect(stopped.skipped).toBe(false);
  await expect(dashboard.locator('#resume-held')).toBeHidden({ timeout: 15_000 });

  // 通知を押したときと同じ場所を開くと、失敗だけに絞り込む
  await dashboard.evaluate(() => {
    location.hash = 'queue-error';
  });
  await expect(dashboard.locator('#filters .chip.active')).toContainText('失敗');
  await expect(dashboard.locator('#queue-empty')).toHaveText('条件に合うファイルはありません');
  expect(new URL(dashboard.url()).hash).toBe('#queue');
});

test('自己診断の結果を出し、設定と見張りを書き出して、読み込むと元に戻る', async ({ linkex, jd2, dashboard }) => {
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', files);
  await dashboard.evaluate(() => {
    location.hash = 'watch';
  });
  await dashboard.locator('#watch-input').fill(SHARE_URL);
  await dashboard.locator('#watch-add').click();
  await expect(dashboard.locator('#watch-list')).toContainText('共有のなまえ');

  await dashboard.evaluate(() => {
    location.hash = 'settings';
  });
  await dashboard.locator('#diagnose').click();
  const lines = dashboard.locator('#diagnose-lines');
  await expect(lines).toContainText('つながる（ビルド 48637', { timeout: 45_000 });
  await expect(lines).toContainText('応答する');
  await expect(lines).not.toContainText('共有のなまえ');
  await expect(lines).not.toContainText('アカウントA');
  await expect(dashboard.locator('#diagnose-copy')).toBeVisible();

  // 数の欄は、離れたときに保存する
  const max = dashboard.locator('[name="maxDownloads"]');
  const saved = async () => (await dashboard.evaluate(() => chrome.storage.local.get('settings'))).settings;
  await max.fill('7');
  await max.blur();
  await expect.poll(async () => (await saved()).maxDownloads).toBe(7);
  const [download] = await Promise.all([dashboard.waitForEvent('download'), dashboard.locator('#config-export').click()]);
  const file = await download.path();

  await max.fill('2');
  await max.blur();
  await expect.poll(async () => (await saved()).maxDownloads).toBe(2);
  await dashboard.evaluate(() => chrome.storage.local.set({ watches: [] }));
  await dashboard.locator('#config-import-file').setInputFiles(file);
  await expect(dashboard.locator('#config-result')).toContainText('見張りを 1件足しました');
  await expect(max).toHaveValue('7');
  expect(jd2.rejected()).toBe(0);
});

test('設定は変えたらすぐ保存する。範囲の外の数は丸め、呼べない接続先は保存せず、ファイルを消す設定は確かめてからオンにする', async ({
  linkex,
  dashboard,
}) => {
  linkex.addAccount('u1', 'アカウントA');
  await dashboard.locator('[data-tab="settings"]').click();
  const saved = async (key) => (await dashboard.evaluate(() => chrome.storage.local.get('settings'))).settings[key];
  const row = (name) => dashboard.locator('.setting', { has: dashboard.locator(`[name="${name}"]`) });
  const field = (name) => dashboard.locator(`[name="${name}"]`);
  // 読み込み終わる（保存してある値が入る）まで待つ
  await expect(field('maxDownloads')).toHaveValue('3');

  await field('maxDownloads').fill('99');
  await field('maxDownloads').blur();
  await expect(field('maxDownloads')).toHaveValue('16');
  await expect(row('maxDownloads')).toContainText('16にして保存しました');
  expect(await saved('maxDownloads')).toBe(16);

  const before = await saved('jdUrl');
  await field('jdUrl').fill('http://192.168.0.2:3128');
  await dashboard.locator('#jd-test').click();
  await expect(row('jdUrl')).toContainText('保存していません');
  expect(await saved('jdUrl')).toBe(before);
  await field('jdUrl').fill(before);
  await dashboard.locator('#jd-test').click();
  await expect(row('jdUrl')).toContainText('接続できました（JD2 ビルド 48637）');

  // ほかの設定がオフの間は効かない設定を、押せなくする
  await field('notifications').click();
  await expect(field('notifyEachShare')).toBeDisabled();
  await expect.poll(() => saved('notifications')).toBe(false);

  await field('cleanupLeftovers').click();
  await expect(field('cleanupLeftovers')).not.toBeChecked();
  await dashboard.locator('#cleanup-no').click();
  await expect(dashboard.locator('#cleanup-confirm')).toBeHidden();
  expect(await saved('cleanupLeftovers')).toBe(false);
  await field('cleanupLeftovers').click();
  await dashboard.locator('#cleanup-yes').click();
  await expect(field('cleanupLeftovers')).toBeChecked();
  await expect.poll(() => saved('cleanupLeftovers')).toBe(true);
  // オフにするときは確かめない
  await field('cleanupLeftovers').click();
  await expect.poll(() => saved('cleanupLeftovers')).toBe(false);
});

test('受け口に届いた共有リンクを取りに行き、キューに足して開始し、結果を受け口に返す', async ({ linkex, jd2, dashboard }) => {
  linkex.addAccount('u1', 'アカウントA');
  linkex.addShare('share1', '共有のなまえ', files);
  const inbox = await startInbox();
  try {
    expect(await inbox.send(`見て ${SHARE_URL}`)).toBe('受け取りました：Linkex 1件');
    await dashboard.locator('[data-tab="settings"]').click();
    await dashboard.locator('[name="inboxUrl"]').fill(inbox.url);
    // 欄を離れると保存し、そのまま接続を確かめる
    await dashboard.locator('#inbox-test').click();
    await expect(dashboard.locator('.setting', { has: dashboard.locator('[name="inboxUrl"]') })).toContainText('接続できました');

    await expect.poll(() => jd2.jd.handed.map((h) => h.name).sort()).toEqual(['a.mp4', 'b.mp4']);
    await expect
      .poll(() => inbox.status())
      .toMatchObject({
        waiting: [],
        recent: [{ app: 'Linkex', url: SHARE_URL, ok: true, note: expect.stringContaining('2件') }],
      });
  } finally {
    await inbox.close();
  }
});

test.describe('手元にあるファイルの記録', () => {
  // 拡張機能のフォルダに書き込むので、このテストだけの写しを使う
  test.use({
    // biome-ignore lint/correctness/noEmptyPattern: Playwright は第1引数を分割代入の形で書くことを求める
    extDir: async ({}, use) => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linkex-owned-'));
      const ext = path.join(dir, 'linkex-jd2-manager');
      await fs.cp(EXT_DIR, ext, { recursive: true });
      await use(ext);
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  });

  test('道具が置いた記録を自動で取り込み、手元にあるファイルを省く', async ({ extDir, linkex, jd2, sw, dashboard }) => {
    const body = 'もう手元にあるファイル';
    const lib = path.join(path.dirname(extDir), 'lib');
    await fs.mkdir(lib);
    await fs.writeFile(path.join(lib, 'べつの名前.mp4'), body);
    const size = Buffer.byteLength(body);
    linkex.addAccount('u1', 'アカウントA');
    linkex.addShare('share1', '共有のなまえ', [
      { ...files[0], size, hash: `${createHash('md5').update(body).digest('hex')}_${size}` },
      files[1],
    ]);
    // 作り物にしないのは、道具（Python）と拡張機能（TypeScript）の形がずれたら気づけるようにするため
    const tool = path.resolve(import.meta.dirname, '../../../../tools/linkex-owned');
    const cache = path.join(path.dirname(extDir), 'cache', 'cache.db');
    await fs.mkdir(path.dirname(cache));
    await fs.writeFile(path.join(path.dirname(cache), 'settings.json'), JSON.stringify({ folders: [lib], extension: extDir }));
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', [path.join(tool, 'owned.py'), '--cache', cache], {
      input: '\n',
    });

    // 1分ごとの見回りを、すぐに起こす
    await sw.evaluate(() => chrome.alarms.create('tick', { when: Date.now(), periodInMinutes: 1 }));
    await dashboard.locator('[data-tab="settings"]').click();
    await expect(dashboard.locator('#hashes-count')).toContainText('1');
    await dashboard.locator('[data-tab="queue"]').click();
    await dashboard.locator('#queue-input').fill(SHARE_URL);
    await dashboard.locator('#queue-add').click();
    await expect.poll(() => jd2.jd.handed.map((h) => h.name)).toEqual(['b.mp4']);
    await expect(dashboard.locator('#add-result')).toContainText('1件');
  });
});
