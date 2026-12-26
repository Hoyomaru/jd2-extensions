// JD2 の対応サイトの見分け方（src/utils/sites.ts）のテスト。
// 実行: npm test
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { contentKey, createSites, domainsOf, nameFromPageTitle, siteOrigins, toRegExp } from '@/utils/sites';
import { JD_PLUGINS } from './jd-plugins';

const sites = createSites(JD_PLUGINS);
const find = (text: string, s = sites) => s.find(text).map((f) => f.url);

test('JD2 のプラグインの形で URL を見分け、サイトの名前と、プラグインが読み取る部分を返す', () => {
  assert.deepEqual(sites.match('https://pixeldrain.com/l/AbCd1234?embed#item=0'), {
    site: 'pixeldrain.com',
    url: 'https://pixeldrain.com/l/AbCd1234?embed#item=0',
    id: 'https://pixeldrain.com/l/AbCd1234',
    direct: false,
  });
  // 別のドメインでも、同じサイト
  assert.equal(sites.match('https://pixeldra.in/u/AbCd1234')?.site, 'pixeldrain.com');
  // # の後ろまで要るサイト
  assert.equal(sites.match('https://mega.nz/folder/AbCd#Key_1')?.id, 'https://mega.nz/folder/AbCd#Key_1');
  assert.equal(sites.match('https://www.makinamania.com/index.php?topic=12')?.site, 'makinamania.net');
  assert.equal(sites.match('https://www.novelcool.com/chapter/Ab-1/22/')?.site, 'novelcool.com');
  assert.equal(sites.match('https://mypikpak.com/s/VLT-1/x')?.site, 'mypikpak.com');
});

test('対応していないページ・URL でないもの・http でないものは null', () => {
  for (const url of [
    'https://pixeldrain.com/about',
    'https://notpixeldrain.com/u/AbCd1234',
    'https://example.com/?u=https://pixeldrain.com/u/AbCd1234',
    'ftp://example.com/x',
    'https://broken.example/abc',
    'pixeldrain.com/u/AbCd1234',
    '',
    undefined,
  ]) {
    assert.equal(sites.match(url), null, String(url));
  }
});

test('専用のプラグインがないファイルの URL は direct。専用のプラグインがあれば、そちらを選ぶ', () => {
  assert.equal(sites.match('https://example.com/dl/a.zip')?.direct, true);
  assert.deepEqual(
    [sites.match('https://bunkr.si/d/a.zip')?.site, sites.match('https://bunkr.si/d/a.zip')?.direct],
    ['bunkr.si', false],
  );
});

test('JD2 から一度も取れていなくても、Gofile と Bunkr は見分けられる', () => {
  const builtin = createSites({});
  assert.equal(builtin.size, 2);
  assert.equal(builtin.match('https://gofile.io/d/AbC123')?.site, 'gofile.io');
  assert.equal(builtin.match('https://bunkr.ws/a/AbC123')?.site, 'bunkr.si');
  assert.equal(builtin.match('https://pixeldrain.com/u/AbCd1234'), null);
});

test('Bunkr：プラグインが知らないドメインは代表のドメインに直し、知っているドメインはそのまま使う', () => {
  assert.equal(sites.match('https://bunkrrr.si/a/AbC123')?.url, 'https://bunkr.si/a/AbC123');
  assert.equal(sites.match('https://bunkr.cr/a/AbC123')?.url, 'https://bunkr.cr/a/AbC123');
  assert.equal(sites.match('https://bunkr.example.com/a/AbC123'), null);
});

test('文の中の URL を、続く日本語・括弧・句読点を除いて、出てきた順に拾う。https:// がなくてもよい', () => {
  assert.deepEqual(find('「https://pixeldrain.com/u/Aaa1」とhttps://bunkr.si/a/Bbb2です。(pixeldra.in/u/Ccc3)'), [
    'https://pixeldrain.com/u/Aaa1',
    'https://bunkr.si/a/Bbb2',
    'https://pixeldra.in/u/Ccc3',
  ]);
  assert.deepEqual(find('https://pixeldrain.com/u/Aaa1,https://pixeldrain.com/u/Bbb2; https://bunkr.si/f/Ccc3.'), [
    'https://pixeldrain.com/u/Aaa1',
    'https://pixeldrain.com/u/Bbb2',
    'https://bunkr.si/f/Ccc3',
  ]);
  // URL の中で対になっている括弧は残す
  assert.deepEqual(find('https://bunkr.si/v/clip_(1)'), ['https://bunkr.si/v/clip_(1)']);
  // 前に文字やドメインが付いたものと、対応していないもの・Gofile（cnl.ts で読む）は拾わない
  assert.deepEqual(find('me@bunkr.si/a/Aaa1 xhttps.bunkr.si/a/Aaa1 https://example.com/ https://gofile.io/d/AbC123'), []);
});

test('形の中のドメインで絞れる時だけ絞り、読み切れない形はどのドメインでも試す', () => {
  assert.deepEqual(domainsOf('https?://(?:www\\.)?(?:\\Qa.com\\E|\\Qb.net\\E)/x/\\d+'), ['a.com', 'b.net']);
  assert.deepEqual(domainsOf('https?://(?:\\w+\\.)?old\\-site\\.com/.+'), ['old-site.com']);
  assert.deepEqual(domainsOf('https?://\\Qa.com\\E/x|https?://www\\.b\\.net/y'), ['a.com', 'www.b.net']);
  for (const s of [
    'https?://(?:www\\.)?site\\.(?:com|net)/x',
    'https?://(?:www\\.)?site\\.com(?:\\.br)?/x',
    'https?://\\Qa.com\\E/x|mega://.+',
    'https?://[^/]+/.*\\.zip',
  ]) {
    assert.equal(domainsOf(s), null, s);
  }
});

test('絞り込みは結果を変えない（1 つずつ全部試したのと同じ）', () => {
  const all = Object.entries(JD_PLUGINS)
    .filter(([site]) => site.includes('.'))
    .flatMap(([site, sources]) => sources.filter(Boolean).map((s) => ({ site, re: toRegExp(s) })));
  const hosts = [
    'pixeldrain.com',
    'www.pixeldra.in',
    'cdn2.bunkr.si',
    'bunkr.cr',
    'get.bunkr.su',
    'makinamania.net',
    'site7.example',
  ];
  for (const host of hosts) {
    for (const path of ['/', '/a/Ab1', '/u/Ab1', '/l/Ab1?x=1', '/f/ab1', '/file/123', '/index.php?topic=3', '/video']) {
      const url = `https://${host}${path}`;
      const longest = Math.max(0, ...all.map((p) => p.re?.exec(url)?.[0].length ?? 0));
      assert.equal(sites.match(url)?.id.length ?? 0, longest, url);
    }
  }
});

test('ドメインだけが違う URL は、同じ中身とみなす', () => {
  const key = (url: string) => contentKey(sites.match(url)!);
  assert.equal(key('https://bunkr.si/a/Ab1'), key('https://bunkr.cr/a/Ab1?page=2'));
  assert.notEqual(key('https://bunkr.si/a/Ab1'), key('https://bunkr.si/a/Ab2'));
  assert.notEqual(key('https://bunkr.si/a/Ab1'), key('https://pixeldrain.com/u/Ab1'));
});

test('ページのタイトルから、前か後ろに付いたサイトの名前を外す', () => {
  const cases: [string, string, string | null][] = [
    ['夏の写真 | 2026 | Bunkr', 'bunkr.si', '夏の写真 | 2026'],
    ['旅行.zip ~ pixeldrain', 'pixeldrain.com', '旅行.zip'],
    ['Google Drive - 旅行', 'drive.google.com', '旅行'],
    ['2026-12-26 の記録', 'bunkr.si', '2026-12-26 の記録'],
    ['next box - x-ray', 'x.com', 'next box - x-ray'],
    ['Bunkr', 'bunkr.si', null],
    [' | Bunkr', 'bunkr.si', null],
    ['', 'bunkr.si', null],
  ];
  for (const [title, site, want] of cases) assert.equal(nameFromPageTitle(title, site), want, title);
});

test('ボタンを出す許可は、そのサイトのドメインと、今開いているページの分だけ頼む', () => {
  assert.deepEqual(siteOrigins(sites.domains('pixeldrain.com'), 'https://pixeldrain.com/u/Ab1'), [
    'https://*.pixeldrain.com/*',
    'https://*.pixeldra.in/*',
    'https://pixeldrain.com/*',
  ]);
  assert.ok(siteOrigins(sites.domains('bunkr.si'), 'https://bunkrrr.si/a/Ab1').includes('https://bunkrrr.si/*'));
  assert.equal(sites.siteOfDomain('pixeldra.in'), 'pixeldrain.com');
  assert.equal(sites.siteOfDomain('example.com'), null);
});
