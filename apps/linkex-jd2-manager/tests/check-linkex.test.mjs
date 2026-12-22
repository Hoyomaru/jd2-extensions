// scripts/check-linkex.mjs の判定。Linkex のコードは使わず、要点だけを書いた小さな入力で確かめる（通信しない）。
// 確かめる名前は、本物の拡張機能のソースから取り出す（ソースの書き方が変わって取り出せなくなったら、ここで分かる）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'vitest';
import {
  checkLinkex,
  clientProblem,
  crawl,
  emptyNeeds,
  entryScripts,
  hasDuration,
  readNeeds,
  relativeScripts,
} from '../scripts/check-linkex.mjs';
import { linkexEndpoints } from '../src/shared/linkex-endpoints.ts';

const read = (path) => fs.readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const sources = () => ({
  endpoints: read('shared/linkex-endpoints.ts'),
  bridge: read('background/linkex-bridge.ts'),
  client: read('content/linkex-client.ts'),
  accounts: read('shared/accounts.ts'),
  accountOps: read('content/account-ops.ts'),
  sharePage: read('content/share-folder.ts'),
  shareEntry: read('entrypoints/content.ts'),
  driveEntry: read('entrypoints/drive-frame.content.ts'),
});
const needs = readNeeds(sources());
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

const CLIENT = `class Request{instance;constructor(i){this.instance=i}get(i,t,a){return this.instance.get(i,{...a,params:t})}post(i,t,a){return this.instance.post(i,t,a)}}const request=new Request(ax);if(!i||i.skipGlobalMessage)return;`;
const EXPORT = 'export{other as a,request as C};';
const sharePaths = needs.paths.filter((p) => p.includes('/share/'));

// 今の Linkex と同じ形の、最小限のページ
const driveEntry = () =>
  [
    CLIENT,
    `const APP="linkex";class Store{prefix;constructor(i){const{prefix:a=\`\${APP}_\`}=i||{};this.prefix=a}}`,
    `const ROOT="user_cache_v1",KEYS={C:"credentials",S:"${needs.trafficKey}"},MEMORY=480*60*60*1e3;`,
    `x={currentUid:u,users:{},refreshTokenUpdatedAt:1,_meta:{},sessionStatus:"online"};y="logged_out";`,
    `const CH="${needs.channel}";send({type:"ACCOUNT_SWITCHED",fromUid:e,toUid:i});`,
    `await ax.post("${needs.refreshPath}",{refreshToken:n},{skipAuth:!0});const{accessToken:s}=o.data;`,
    ...needs.paths.filter((p) => p !== needs.refreshPath && !sharePaths.includes(p)).map((p) => `r.get("${p}",e);`),
    `q={${needs.params.map((p) => `${camel(p)}:1`).join(',')}};z={${needs.quota.map((p) => `${p}:1`).join(',')}};`,
    EXPORT,
  ].join('');
const shareChunk = () =>
  [
    ...sharePaths.map((p) => `r.get("${p}",n);`),
    ...needs.crumbClasses.map((c) =>
      c.startsWith('icon-') ? `f.jsx(I,{name:"${c.slice(5)}"});` : `f.jsx("div",{className:"${c} absolute"});`,
    ),
    'c=`icon icon-$'.concat('{e}`;'),
  ].join('');

const page = (url, dir, entry, chunk = '') => {
  const script = new URL(
    `${needs[dir === 'drive' ? 'driveScript' : 'landingScript'].source.replaceAll('\\', '').replace(/\[.*$/, '')}AbC-1.js`,
    url,
  ).href;
  return {
    url,
    headers: {},
    scripts: [script],
    modules: new Map([
      [script, entry],
      [new URL('./chunk-1.js', script).href, chunk],
    ]),
  };
};
const good = () => ({
  needs,
  drive: page(needs.driveUrl, 'drive', driveEntry()),
  shares: [
    page('https://www.linkex.io/f/x', 'landing', CLIENT + EXPORT, shareChunk()),
    page('https://l2e.click/d/x', 'landing', CLIENT + EXPORT, shareChunk()),
  ],
});
const failed = (input) =>
  checkLinkex(input)
    .filter((r) => !r.ok)
    .map((r) => `${r.name}|${r.detail}`);
/** ページの JS の一部を書き換える（書き換わらなければテストの間違い） */
const edit = (p, from, to) => {
  let hit = false;
  for (const [k, src] of p.modules) {
    if (!src.includes(from)) continue;
    hit = true;
    p.modules.set(k, src.replaceAll(from, to));
  }
  assert.ok(hit, `${from} が無い`);
};

test('拡張機能のソースから、確かめる名前をすべて取り出せる', () => {
  assert.deepEqual(emptyNeeds(needs), []);
  assert.equal(needs.memoryMs, 480 * 60 * 60 * 1000);
  assert.equal(needs.storageKey, 'linkex_user_cache_v1');
  assert.ok(needs.crumbClasses.includes('icon-breadcrumb_slash'));
  assert.ok(!needs.crumbClasses.includes('collapsed'), 'パネル自身のクラスは見ない');
  // 呼び先の一覧にあるものは、1つ残らず点検する
  for (const make of Object.values(linkexEndpoints)) assert.ok(needs.paths.includes(make('a', 'b').path), make('a', 'b').path);
  assert.ok(needs.paths.includes(needs.refreshPath));
});

test('今の Linkex と同じ形ならすべて ✔', () => {
  assert.deepEqual(failed(good()), []);
});

test('API のパスが変わったら、どれかを出す（前方だけ同じ別のパスでは ✔ にしない）', () => {
  for (const path of needs.paths) {
    const p = good();
    for (const target of [p.drive, ...p.shares])
      for (const [k, src] of target.modules) target.modules.set(k, src.replaceAll(`"${path}"`, `"${path}/v2"`));
    const rows = failed(p);
    assert.equal(rows.length, 1, `${path}: ${rows}`);
    assert.ok(rows[0].startsWith('API のパス') && rows[0].endsWith(`見つからない: ${path}`), rows[0]);
  }
});

test('通信部品の形が変わったら ✖（片方の共有ページだけでも分かる）', () => {
  const p = good();
  edit(p.shares[1], 'request as C', 'Request as C');
  assert.deepEqual(failed(p), [
    '共有ページ l2e.click：通信部品（get・post・instance）を export している|通信部品を export していない',
  ]);
  assert.equal(clientProblem(CLIENT + EXPORT), '');
  assert.equal(
    clientProblem(
      'var R=class{instance;constructor(e){this.instance=e}get(e,t){return this.instance.get(e,t)}post(e,t){return this.instance.post(e,t)}},$=new R(a);export{$ as x};',
    ),
    '',
  );
  assert.equal(clientProblem(CLIENT.replace('post(i,t,a){', 'send(i,t,a){') + EXPORT), 'post が無い');
  assert.equal(clientProblem(CLIENT.replace('this.instance=i', 'this.http=i') + EXPORT), 'instance を持つクラスが見つからない');
});

test('入り口のスクリプトの名前・ページの URL・埋め込みの可否', () => {
  const p = good();
  p.drive.scripts = ['https://www.linkex.io/drive/main.js'];
  p.drive.url = 'https://www.linkex.io/login';
  p.drive.headers = { 'content-security-policy': "default-src 'self'; frame-ancestors 'self'" };
  assert.deepEqual(failed(p), [
    'ドライブのページの URL|https://www.linkex.io/login',
    "ドライブを拡張機能の裏のページに埋め込める|frame-ancestors 'self'",
    'ドライブ：入り口のスクリプトの名前|見つかったもの: https://www.linkex.io/drive/main.js',
  ]);
});

test('アカウントの保存場所・形・期限・知らせが変わったら ✖', () => {
  const cases = [
    ['user_cache_v1', 'user_cache_v2', 'アカウントの保存場所'],
    ['"linkex"', '"other"', 'アカウントの保存場所'],
    ['refreshTokenUpdatedAt', 'refreshedAt', 'アカウントの保存の形'],
    ['480*60*60*1e3', '720*60*60*1e3', 'ログイン情報の期限'],
    ['ACCOUNT_SWITCHED', 'SWITCHED', 'アカウントを切り替えたとき'],
    ['skipAuth', 'noAuth', 'ログイン情報の更新の形'],
  ];
  for (const [from, to, name] of cases) {
    const p = good();
    edit(p.drive, from, to);
    assert.ok(
      failed(p).some((r) => r.startsWith(name)),
      `${from} → ${to}`,
    );
  }
});

test('送る項目の名前が変わったら ✖（同じ綴りのアイコン名があっても見逃さない）', () => {
  const p = good();
  edit(p.drive, 'selectAll:1', 'all:1,icon:{select_all:1}');
  assert.deepEqual(failed(p), [`送る項目の名前（${needs.params.length} 個）|見つからない: select_all`]);
});

test('パンくずのクラスが変わったら ✖', () => {
  const p = good();
  edit(p.shares[0], 'name:"breadcrumb_slash"', 'name:"chevron"');
  assert.deepEqual(failed(p), ['共有ページ www.linkex.io：パンくずのクラス|見つからない: icon-breadcrumb_slash']);
});

test('ソースから名前を取り出せなくなったら、✔ にせず ✖ にする', () => {
  const broken = readNeeds({ ...sources(), sharePage: '' });
  assert.deepEqual(emptyNeeds(broken), ['crumbClasses']);
  assert.ok(failed({ ...good(), needs: broken }).some((r) => r.includes('crumbClasses')));
});

test('期限は、数字の掛け算の書き方が違っても同じ長さなら見つける', () => {
  const ms = 480 * 60 * 60 * 1000;
  assert.equal(hasDuration('a=480*60*60*1e3;', ms), true);
  assert.equal(hasDuration('a=1728e6;', ms), true);
  assert.equal(hasDuration('a=20*24*60*60*1000,', ms), true);
  assert.equal(hasDuration('a=720*60*60*1e3;', ms), false);
});

test('入り口から相対の import をたどって JS を集める', async () => {
  const html = '<script src="/x.js"></script><script type="module" crossorigin src="/drive/index-a.js"></script>';
  assert.deepEqual(entryScripts(html, 'https://e.test/drive/'), ['https://e.test/drive/index-a.js']);
  assert.deepEqual(
    relativeScripts('import{a}from"./b.js";import"./c.js";const d=()=>import("../d.js");import x from "https://cdn/x.js"'),
    ['./b.js', './c.js', '../d.js'],
  );
  const site = {
    'https://e.test/a/index.js': 'import"./b.js"',
    'https://e.test/a/b.js': 'import"./index.js";import"../c.js"',
    'https://e.test/c.js': '',
  };
  const modules = await crawl(async (u) => site[u], 'https://e.test/a/index.js');
  assert.deepEqual([...modules.keys()], Object.keys(site));
  assert.equal(modules.get('https://e.test/a/b.js'), site['https://e.test/a/b.js']);
});
