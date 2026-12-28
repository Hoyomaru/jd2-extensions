// E2E テストの土台。Playwright 同梱の Chromium にこの拡張機能を入れて起動する。
// - 読み込むフォルダは環境変数 EXT_DIR（既定はビルドの出力 .output/chrome-mv3。先に npm run build する）
// - gofile.io への要求は作り物のページと画面部品の JS（fake-gofile.mjs）で返し、127.0.0.1（作り物の JD2、fake-jd2.mjs）は通し、
//   それ以外の外への要求はすべて止める（名前解決を止める決まりからも 127.0.0.1 は外す。本物の JD2 のポートだけは止める）。
//   名前解決も止めるので、作り物を通らなかった要求も外へは出ない
// - テストごとに新しいプロファイルで起動する（storage は毎回空）。popup.spec.mjs だけは 1 つの Chromium を使い回し、毎回片付ける
import { test as base, chromium, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeGofileModule, fakeGofilePage } from './fake-gofile.mjs';

const EXT_DIR = path.resolve(process.env.EXT_DIR || '.output/chrome-mv3');

async function routeRequest(route) {
  const url = new URL(route.request().url());
  if (url.protocol === 'chrome-extension:' || url.protocol === 'data:') return route.continue();
  // 作り物の JD2（fake-jd2.mjs。このパソコンの中だけ）
  if (url.protocol === 'http:' && url.hostname === '127.0.0.1') return route.continue();
  if (url.protocol === 'https:' && /^(www\.)?gofile\.io$/i.test(url.hostname)) {
    const js = fakeGofileModule(url);
    if (js) return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: js });
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fakeGofilePage(url) });
  }
  // JD2 の対応サイト（Gofile のほか）の作り物。外のスクリプトや style を断る、きびしい CSP を付ける
  if (url.protocol === 'https:' && url.hostname === 'bunkr.si') {
    const album = url.pathname.startsWith('/a/');
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      headers: { 'content-security-policy': "default-src 'none'" },
      body: `<!doctype html><title>${album ? '夏の写真 | Bunkr' : 'Bunkr'}</title><a href="/f/File1111">1</a>`,
    });
  }
  return route.abort('blockedbyclient');
}

// 許可（optional_host_permissions）をもらった時の形を作る。許可を聞く画面はテストから押せないので、
// 出力の写しの manifest に、初めから許可するサイトとして書き足す
function grantedCopy(origins) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jd2-ext-'));
  fs.cpSync(EXT_DIR, dir, { recursive: true });
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.host_permissions.push(...origins);
  fs.writeFileSync(file, JSON.stringify(manifest));
  return dir;
}

// つないでよいのは 127.0.0.1 の作り物だけ。このパソコンで本物の JD2 が動いていても触らないよう、JD2 の決まったポート
// （ローカル API の 3128 と、Click'n'Load の 9666）は止める。上から順に、初めに当てはまった決まりが使われる
const HOST_RULES = [
  'MAP 127.0.0.1:3128 ~NOTFOUND',
  'MAP 127.0.0.1:9666 ~NOTFOUND',
  'MAP 127.0.0.1 127.0.0.1',
  'MAP * ~NOTFOUND',
].join(', ');

async function launch(dir) {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: !process.env.HEADED,
    args: [
      `--disable-extensions-except=${dir}`,
      `--load-extension=${dir}`,
      `--host-resolver-rules=${HOST_RULES}`,
      '--disable-background-networking',
      '--disable-component-update',
      '--no-first-run',
      // 画面は画像で比べないので、GPU の処理（ソフトでの代わりの描画も）を動かさない。CPU とメモリを2割ほど減らせる
      '--disable-gpu',
      '--disable-software-rasterizer',
    ],
  });
  await context.route('**/*', routeRequest);
  return context;
}

export const test = base.extend({
  // 許可したことにするサイト（test.use({ grant: [...] })）
  grant: [[], { option: true }],
  context: async ({ grant }, use) => {
    const dir = grant.length ? grantedCopy(grant) : EXT_DIR;
    const context = await launch(dir);
    await use(context);
    await context.close();
    if (dir !== EXT_DIR) fs.rmSync(dir, { recursive: true, force: true });
  },
  sw: async ({ context }, use) => {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await use(sw);
  },
  extensionId: async ({ sw }, use) => {
    await use(new URL(sw.url()).host);
  },
});

// ---- 1 つの Chromium で続けて動かすテスト（popup.spec.mjs）----
let shared = null;
export const sharedTest = test.extend({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright は第1引数を分割代入の形で書くことを求める
  context: async ({}, use) => {
    if (shared) await cleanUp(shared);
    else shared = await launch(EXT_DIR);
    await use(shared);
  },
});
// 起動した時の形に戻す：起動した時からある空のページだけを残し、保存した中身とアラームを消す
async function cleanUp(context) {
  for (const page of context.pages()) if (page.url() !== 'about:blank') await page.close();
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  // ポップアップの localStorage（欄の開き具合）は service worker から消せないので、DevTools の口から消す
  const cdp = await context.newCDPSession(context.pages()[0]);
  const origin = `chrome-extension://${new URL(sw.url()).host}`;
  await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage' });
  await cdp.detach();
  const clear = () =>
    sw.evaluate(async () => {
      const areas = [chrome.storage.local, chrome.storage.sync, chrome.storage.session];
      await Promise.all([chrome.alarms.clearAll(), ...areas.map((a) => a.clear())]);
      return (await Promise.all(areas.map((a) => a.get(null)))).flatMap(Object.keys);
    });
  // 起動した直後の拡張機能が自分の記録を書くのと重なることがあるので、空になるまで消し直す
  await expect.poll(clear, '前のテストの中身が残っていない').toEqual([]);
}
export async function closeShared() {
  await shared?.close();
  shared = null;
}

export { expect };

// ---- service worker の中で chrome API を呼ぶ ----
export const allTabs = (sw) => sw.evaluate(() => chrome.tabs.query({}));
export const gofileTabUrls = async (sw) =>
  (await allTabs(sw))
    .map((t) => t.pendingUrl || t.url)
    .filter((u) => /gofile\.io\/d\//.test(u))
    .sort();
export const storageGet = (sw, area, key) => sw.evaluate(([a, k]) => chrome.storage[a].get(k ?? null), [area, key ?? null]);
export const storageSet = (sw, area, items) => sw.evaluate(([a, i]) => chrome.storage[a].set(i), [area, items]);
export const logOf = async (sw) => (await storageGet(sw, 'local', 'log')).log ?? [];
export const badgeText = (sw) => sw.evaluate(() => chrome.action.getBadgeText({}));

// ポップアップをタブで開く
export async function openPopup(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}

// ---- ページの中の送るボタン ----
// 中身は閉じた shadow root にあり、ページからもテストの locator からも見えないので、文字は DevTools の口から読む
export async function buttonText(page) {
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  await cdp.detach();
  const texts = [];
  const walk = (node, inside) => {
    const here = inside || (node.attributes ?? []).includes('jd2-link-manager-button');
    if (here && node.nodeName === '#text') texts.push(node.nodeValue);
    for (const c of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) walk(c, here);
  };
  walk(root, false);
  return texts.length ? texts[0] : null;
}
// 本物のマウスで押す。where: 'send' は左側、'hide' は右端の ×
export async function clickButton(page, where = 'send') {
  const box = await page.locator('#jd2-link-manager-button').boundingBox();
  await page.mouse.click(where === 'send' ? box.x + 20 : box.x + box.width - 12, box.y + box.height / 2);
}

// Gofile のページを開く。拡張機能がすぐ閉じることがあるので、移動の失敗は無視する
export async function openGofile(context, id) {
  const page = await context.newPage();
  await page.goto(`https://gofile.io/d/${id}`).catch(() => {});
  return page;
}
