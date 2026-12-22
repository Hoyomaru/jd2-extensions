// Linkex の依存点の点検。
//   Linkex の公開ページと JS を読み（ログインなし・GET だけ。API は呼ばない）、拡張機能が頼っている部品がまだあるかを
//   1 つずつ確かめる。docs/dev/dependencies.md の「Linkex への依存点」の表と対応する。
//   Linkex の更新で壊れたことを、利用者が気づく前に知るためのもの。
//
//   node scripts/check-linkex.mjs      … ✔ / ✖ の一覧を出す。✖ があれば終了コード 1、読めずに点検できなければ 2
//
//   API のパスや保存場所の名前は、ここに書き写さず拡張機能のソースから取り出す（readNeeds。ソースとずれないように）。
//   判定（checkLinkex）は取ってきた文字列だけを見る関数にしてあり、tests/check-linkex.test.mjs で確かめる。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const UA = 'Mozilla/5.0 (compatible; weekly-check)';
const MAX_MODULES = 300;
const PARALLEL = 8;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unique = (list) => [...new Set(list)];
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

// ---------------------------------------------------------------------------
// 拡張機能のソースから、Linkex に頼っているものを取り出す
// ---------------------------------------------------------------------------

/**
 * @param {Record<'endpoints'|'bridge'|'client'|'accounts'|'accountOps'|'sharePage'|'shareEntry'|'driveEntry', string>} src 拡張機能のソース
 */
export function readNeeds(src) {
  const all = [src.endpoints, src.bridge, src.accountOps].join('\n');
  // ページの入り口のスクリプトを探す正規表現（/\/drive\/…index-[^/]+\.js(\?.*)?$/ の形）
  const scriptPattern = (dir) => {
    const body = src.client.match(new RegExp(`/(\\\\/${dir}\\\\/.+?\\$)/`))?.[1];
    return body ? new RegExp(body) : null;
  };
  // パンくずを読む関数の中だけを見る（ほかの所には、拡張機能のパネル自身のクラスもある）
  const crumbs = src.sharePage.match(/function readCrumbs\([\s\S]*?\n\}/)?.[0] ?? '';
  const matches = (entry) => [...entry.matchAll(/'(https:\/\/[^'*]+\/)\*'/g)].map((m) => m[1]);
  const [hours, ...units] = (src.accounts.match(/MEMORY_MS = ([\d *_]+);/)?.[1] ?? '')
    .split('*')
    .map((n) => Number(n.replace(/_/g, '')));
  return {
    /** API のパス */
    paths: unique([...all.matchAll(/'(\/[a-z]+\/[a-z]+\/v\d+\/[a-z_/]+)'/g)].map((m) => m[1])).sort(),
    /** 更新に使う API のパス */
    refreshPath: src.accountOps.match(/client\.post\(\s*'([^']+)'/)?.[1] ?? '',
    /** 送る項目の名前（snake_case）。Linkex の JS では camelCase で書かれ、送る直前に変換される */
    params: unique([...src.endpoints.matchAll(/\b([a-z]+(?:_[a-z]+)+):/g)].map((m) => m[1])).sort(),
    /** 容量・転送量の応答の項目 */
    quota: [...src.endpoints.matchAll(/export interface (?:Usage|Traffic) \{([^}]*)\}/g)].flatMap((m) =>
      [...m[1].matchAll(/(\w+):/g)].map((f) => f[1]),
    ),
    driveScript: scriptPattern('drive'),
    landingScript: scriptPattern('landing'),
    storageKey: src.accountOps.match(/const KEY = '([^']+)'/)?.[1] ?? '',
    trafficKey: src.bridge.match(/'([\w.]*storageSpace)'/)?.[1] ?? '',
    channel: src.bridge.match(/new BroadcastChannel\('([^']+)'\)/)?.[1] ?? '',
    /** ログイン情報の期限（ミリ秒） */
    memoryMs: units.reduce((a, b) => a * b, hours),
    /** パンくずの区切りと、幅を測るための見えない部品のクラス */
    crumbClasses: unique([...crumbs.matchAll(/classList\.contains\('([^']+)'\)/g)].map((m) => m[1])),
    driveUrl: matches(src.driveEntry)[0] ?? '',
    shareUrls: matches(src.shareEntry),
  };
}

// ---------------------------------------------------------------------------
// Linkex の JS を集める
// ---------------------------------------------------------------------------

/** ページの入り口のスクリプト（type="module"）の URL */
export function entryScripts(html, base) {
  return [...html.matchAll(/<script\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => /\btype="module"/.test(tag))
    .flatMap((tag) => tag.match(/\bsrc="([^"]+)"/)?.[1] ?? [])
    .map((s) => new URL(s, base).href);
}

/** 相対の JS への参照（静的・動的の import） */
export const relativeScripts = (src) => unique([...src.matchAll(/["'`](\.{1,2}\/[^"'`\s]+\.js)["'`]/g)].map((m) => m[1]));

/** entry から相対の import をたどって JS を集める。Map<URL, ソース>（先頭が entry） */
export async function crawl(fetchScript, entry) {
  const modules = new Map([[entry, '']]);
  let queue = [entry];
  while (queue.length) {
    const batch = queue.slice(0, PARALLEL);
    queue = queue.slice(PARALLEL);
    const sources = await Promise.all(batch.map(fetchScript));
    for (const [i, src] of sources.entries()) {
      modules.set(batch[i], src);
      for (const spec of relativeScripts(src)) {
        const next = new URL(spec, batch[i]).href;
        if (modules.has(next)) continue;
        // 途中までしか読まずに ✖ と決めつけない
        if (modules.size >= MAX_MODULES) throw new Error(`JS が多すぎます（${MAX_MODULES} 個まで）: ${entry}`);
        modules.set(next, '');
        queue.push(next);
      }
    }
  }
  return modules;
}

// ---------------------------------------------------------------------------
// 判定
// ---------------------------------------------------------------------------

/**
 * 通信部品（get・post・instance を持つもの）を作り、入り口から export しているか。
 * 名前は圧縮で変わるので、形で探す。
 * @returns {string} 問題（無ければ空）
 */
export function clientProblem(entrySrc) {
  const cls = entrySrc.match(
    /(?:\bclass\s+([\w$]+)|([\w$]+)\s*=\s*class(?:\s+[\w$]+)?)\s*\{[^{}]*constructor\(([\w$]+)\)\s*\{\s*this\.instance\s*=\s*\3\b/,
  );
  if (!cls) return 'instance を持つクラスが見つからない';
  const body = entrySrc.slice(cls.index, cls.index + 1000);
  for (const method of ['get', 'post']) {
    if (!new RegExp(`[};\\s]${method}\\([^)]*\\)\\s*\\{\\s*return this\\.instance\\.${method}\\(`).test(body))
      return `${method} が無い`;
  }
  const made = [...entrySrc.matchAll(new RegExp(`([\\w$]+)\\s*=\\s*new ${escapeRe(cls[1] ?? cls[2])}\\(`, 'g'))].map((m) => m[1]);
  if (!made.length) return '通信部品を作っていない';
  const exported = [...entrySrc.matchAll(/export\s*\{([^}]*)\}/g)].flatMap((m) =>
    m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]),
  );
  return made.some((name) => exported.includes(name)) ? '' : '通信部品を export していない';
}

/** 期限の書き方（480*60*60*1e3 など、数字の掛け算）の中に、同じ長さのものがあるか */
export const hasDuration = (src, ms) =>
  [...src.matchAll(/(?<![\w.*])\d[\de]*(?:\*\d[\de]*)*(?![\w.*])/g)].some(
    (m) => m[0].split('*').reduce((a, n) => a * Number(n), 1) === ms,
  );

const hasWord = (src, word) => new RegExp(`(?<![\\w$])${escapeRe(word)}(?![\\w$])`).test(src);
const missingNote = (list) => (list.length ? `見つからない: ${list.join('、')}` : '');

/** 名前が取り出せなかった項目（拡張機能のソースの書き方が変わったとき。何も確かめずに ✔ にしない） */
export const emptyNeeds = (needs) =>
  Object.entries(needs)
    .filter(([, v]) => !v || (Array.isArray(v) && !v.length))
    .map(([k]) => k);

/**
 * @typedef {{ url: string, scripts: string[], modules: Map<string, string>, headers?: Record<string, string> }} Page
 *   url は移動した後の URL、scripts は入り口のスクリプト、modules はその先頭からたどった JS
 * @param {{ needs: ReturnType<typeof readNeeds>, drive: Page, shares: Page[] }} p
 * @returns {{ name: string, ok: boolean, detail: string }[]}
 */
export function checkLinkex({ needs, drive, shares }) {
  const rows = [];
  const row = (name, ok, detail = '') => rows.push({ name, ok: !!ok, detail });
  const join = (page) => [...page.modules.values()].join('\n');
  const entryOf = (page) => page.modules.values().next().value ?? '';
  const driveSrc = join(drive);
  const all = [driveSrc, ...shares.map(join)].join('\n');

  const empty = emptyNeeds(needs);
  row('拡張機能のソースから、確かめる名前を取り出せる', !empty.length, missingNote(empty));

  // ドライブのページと埋め込み
  row('ドライブのページの URL', needs.driveUrl && drive.url.startsWith(needs.driveUrl), drive.url);
  const frame = [
    drive.headers?.['x-frame-options'],
    drive.headers?.['content-security-policy']?.match(/frame-ancestors[^;]*/i)?.[0],
  ].filter(Boolean);
  row('ドライブを拡張機能の裏のページに埋め込める', !frame.length, frame.join('、'));

  // ページの通信部品
  const client = (label, page, pattern) => {
    const script = page.scripts.find((s) => pattern?.test(s));
    row(`${label}：入り口のスクリプトの名前`, script, script ?? `見つかったもの: ${page.scripts.join('、') || 'なし'}`);
    const problem = clientProblem(entryOf(page));
    row(`${label}：通信部品（get・post・instance）を export している`, !problem, problem);
    const flags = missingNote(['skipGlobalMessage'].filter((f) => !new RegExp(`\\.${f}\\b`).test(entryOf(page))));
    row(`${label}：エラー表示を止める指定（skipGlobalMessage）`, !flags, flags);
  };
  client('ドライブ', drive, needs.driveScript);
  for (const page of shares) client(`共有ページ ${new URL(page.url).hostname}`, page, needs.landingScript);

  // API
  const noPath = needs.paths.filter((p) => !new RegExp(`["'\`]${escapeRe(p)}["'\`?]`).test(all));
  row(`API のパス（${needs.paths.length} 個）`, !noPath.length, missingNote(noPath));
  const noParam = needs.params.filter((p) => !hasWord(all, camel(p)));
  row(`送る項目の名前（${needs.params.length} 個）`, !noParam.length, missingNote(noParam));
  const noQuota = needs.quota.filter((p) => !hasWord(all, p));
  row('容量・転送量の項目の名前', !noQuota.length, missingNote(noQuota));

  // アカウントの保存場所
  const [prefix, ...restOfKey] = needs.storageKey.split('_');
  const rootKey = restOfKey.join('_');
  const store = [...drive.modules.values()].find((s) => s.includes(rootKey)) ?? '';
  row(
    `アカウントの保存場所（localStorage の ${needs.storageKey}）`,
    // 「linkex_」は、アプリの名前と「_」をつないで作っている
    store.includes(needs.storageKey) ||
      (rootKey && store && /prefix\b[^;]{0,40}\$\{[\w$]+\}_`/.test(store) && new RegExp(`["'\`]${prefix}["'\`]`).test(store)),
    store ? '' : `${rootKey} が見つからない`,
  );
  const fields = [
    'currentUid',
    'users',
    'credentials',
    'refreshToken',
    'refreshTokenUpdatedAt',
    '_meta',
    'sessionStatus',
    'online',
    'logged_out',
  ];
  const noField = [...fields, needs.trafficKey].filter((f) => !hasWord(store, f));
  row('アカウントの保存の形（項目の名前）', !noField.length, missingNote(noField));
  const sameMemory = hasDuration(store, needs.memoryMs);
  row(`ログイン情報の期限（${needs.memoryMs / 3_600_000} 時間）`, sameMemory, sameMemory ? '' : '同じ長さの時間が見つからない');
  const noSwitch = [needs.channel, 'ACCOUNT_SWITCHED', 'fromUid', 'toUid'].filter((f) => !hasWord(driveSrc, f));
  row('アカウントを切り替えたときのほかのタブへの知らせ', !noSwitch.length, missingNote(noSwitch));

  // ログイン情報の更新
  const at = driveSrc.indexOf(needs.refreshPath);
  const refresh = at < 0 || !needs.refreshPath ? '' : driveSrc.slice(at, at + 400);
  const noRefresh = ['refreshToken', 'skipAuth', 'accessToken'].filter((f) => !hasWord(refresh, f));
  row(
    'ログイン情報の更新の形（refreshToken を送り、accessToken が返る。skipAuth が効く）',
    !noRefresh.length,
    missingNote(noRefresh),
  );

  // 共有ページのパンくず
  for (const page of shares) {
    const src = join(page);
    const noClass = needs.crumbClasses.filter((c) => {
      const icon = c.match(/^icon-(.+)$/)?.[1];
      // アイコンは name から icon-<name> のクラスを作っている
      if (icon) return !(new RegExp(`name:["'\`]${escapeRe(icon)}["'\`]`).test(src) && /icon-\$\{/.test(src)) && !hasWord(src, c);
      return !hasWord(src, c);
    });
    row(`共有ページ ${new URL(page.url).hostname}：パンくずのクラス`, !noClass.length, missingNote(noClass));
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 実行
// ---------------------------------------------------------------------------

/** GET する。つながらない・5xx のときは 2 回までやり直す（一時的な失敗で知らせを出さないため） */
async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${url}`), { final: res.status < 500 });
      return { url: res.url, headers: Object.fromEntries(res.headers), text: await res.text() };
    } catch (e) {
      if (e.final || attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function fetchScript(url) {
  const res = await get(url);
  // 無いファイルにも 200 でページの HTML を返すことがある
  if (!/javascript/.test(res.headers['content-type'] ?? '')) throw new Error(`JS ではありません: ${url}`);
  return res.text;
}

async function loadPage(url, pattern) {
  const { url: finalUrl, headers, text } = await get(url);
  const scripts = entryScripts(text, finalUrl);
  const entry = scripts.find((s) => pattern?.test(s)) ?? scripts[0];
  return { url: finalUrl, headers, scripts, modules: entry ? await crawl(fetchScript, entry) : new Map() };
}

async function main() {
  const read = (path) => fs.readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
  const needs = readNeeds({
    endpoints: read('shared/linkex-endpoints.ts'),
    bridge: read('background/linkex-bridge.ts'),
    client: read('content/linkex-client.ts'),
    accounts: read('shared/accounts.ts'),
    accountOps: read('content/account-ops.ts'),
    sharePage: read('content/share-folder.ts'),
    shareEntry: read('entrypoints/content.ts'),
    driveEntry: read('entrypoints/drive-frame.content.ts'),
  });
  if (!needs.driveUrl || !needs.shareUrls.length) throw new Error('拡張機能のソースから、点検するページの URL を取り出せません');

  // linkex.io と l2e.click は別の版の JS を配っていることがあるので、両方見る（www. の有無は同じとみなす）。
  // 「x」という共有は無いが、ページと JS は返る
  const hosts = new Map(needs.shareUrls.map((u) => [new URL(u).hostname.replace(/^www\./, ''), `${u}x`]));
  const [drive, ...shares] = await Promise.all([
    loadPage(needs.driveUrl, needs.driveScript),
    ...[...hosts.values()].map((u) => loadPage(u, needs.landingScript)),
  ]);

  const rows = checkLinkex({ needs, drive, shares });
  const ng = rows.filter((r) => !r.ok);
  const count = [drive, ...shares].reduce((n, p) => n + p.modules.size, 0);
  console.log(`Linkex の依存点（${new Date().toISOString()}、JS ${count} 個を読んだ）`);
  console.log(rows.map((r) => `${r.ok ? '✔' : '✖'} ${r.name}${r.detail ? `: ${r.detail}` : ''}`).join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const md = [
      '## Linkex の依存点',
      '',
      '| | 項目 | 詳細 |',
      '|---|---|---|',
      ...rows.map((r) => `| ${r.ok ? '✔' : '✖'} | ${r.name} | ${r.detail} |`),
    ];
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md.join('\n')}\n`);
  }
  if (ng.length) {
    console.error(
      `\n✖ が ${ng.length} つあります。docs/dev/dependencies.md の「Linkex への依存点」を見て、該当する箇所を確かめてください。`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  main().catch((e) => {
    console.error('点検できませんでした（Linkex に依存点が無くなったとは限りません）');
    console.error(e);
    process.exitCode = 2;
  });
}
