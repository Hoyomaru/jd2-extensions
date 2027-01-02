// JD2 で落とし終えたかの判定（src/utils/jd2.ts）のテスト。
// 実行: npm test
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createSites, isShortened, type Sites } from '@/utils/sites';
import {
  capDropped,
  DROPPED_MAX,
  DROPPED_TTL,
  MISSING_CHECKS,
  NOT_SEEN_MS,
  PENDING_MAX_MS,
  checkJdUrl,
  decidePending,
  finishedBeforeMissing,
  jdContentId,
  jdLinkState,
  linksByContent,
  linksOf,
  pendingState,
  sitesFor,
  startPending,
  watchIdFromUrl,
  watchUrl,
  type JdLink,
  type PendingEntry,
} from '@/utils/jd2';

const T0 = 1_700_000_000_000;
const MIN = 60_000;
const url = (id: string) => `https://gofile.io/d/${id}`;
const fin = (uuid: number, size = 100): JdLink => ({
  uuid,
  url: url('Aaa111'),
  finished: true,
  bytesLoaded: size,
  bytesTotal: size,
  statusIconKey: 'true',
});
const active = (uuid: number, loaded = 10, extra: Partial<JdLink> = {}): JdLink => ({
  uuid,
  url: url('Aaa111'),
  finished: false,
  running: true,
  speed: 0,
  bytesLoaded: loaded,
  bytesTotal: 100,
  ...extra,
});
const fresh = (): PendingEntry => ({ sentAt: T0, links: {} });

// 見張りを何回か進める（steps：その回の一覧。grabbed はリンクグラバーの数）
function run(steps: { downloads: JdLink[]; grabbed?: number; at: number }[], entry = fresh()) {
  let e = entry;
  let verdict = 'wait';
  for (const s of steps) {
    const r = decidePending(e, s.downloads, s.grabbed ?? 0, s.at);
    verdict = r.verdict;
    e = r.next;
    if (verdict !== 'wait') break;
  }
  return { verdict, entry: e };
}

// ---- リンクの状態 ----
test('jdLinkState: 完了・途中で切れた・失敗・止められた・動いている', () => {
  assert.equal(jdLinkState(fin(1)), 'done');
  assert.equal(jdLinkState({ ...fin(1), statusIconKey: undefined }), 'done');
  assert.equal(jdLinkState({ ...fin(1), bytesLoaded: 50 }), 'truncated');
  assert.equal(jdLinkState({ ...fin(1), bytesTotal: -1, bytesLoaded: 50 }), 'done'); // 大きさが分からない
  assert.equal(jdLinkState({ ...fin(1), statusIconKey: 'false' }), 'failed');
  assert.equal(jdLinkState(active(1, 10, { statusIconKey: 'false' })), 'failed');
  assert.equal(jdLinkState(active(1, 10, { enabled: false })), 'held');
  assert.equal(jdLinkState(active(1, 10, { skipped: true })), 'held');
  assert.equal(jdLinkState(active(1)), 'active');
});

// 解凍とほかの所からの取得のアイコンは、JD2 の公開ソース（DownloadsAPIV2Impl の setStatus）から
test('jdLinkState: 完了した後に解凍などでアイコンが変わっても、失敗にしない', () => {
  for (const statusIconKey of ['extract', 'extract_ok', 'extract_error', 'true-orange']) {
    assert.equal(jdLinkState({ ...fin(1), statusIconKey }), 'done', statusIconKey);
    assert.equal(jdLinkState({ ...fin(1), statusIconKey, bytesLoaded: 50 }), 'truncated', statusIconKey);
    assert.equal(pendingState(T0, [{ ...fin(1), statusIconKey }], 0), 'active', statusIconKey);
  }
});

// ---- コンテンツとの結び付け ----
test('jdContentId: Gofile のフォルダの URL から ID を取る（directhttp:// 付きも）', () => {
  assert.equal(jdContentId('https://gofile.io/d/Aaa111'), 'Aaa111');
  assert.equal(jdContentId('directhttp://https://gofile.io/d/Aaa111'), 'Aaa111');
  assert.equal(jdContentId('https://store1.gofile.io/download/x/file.zip'), null);
  // ほかのサイトは、一覧を渡した時だけ見分ける。アルバムの中のファイルにも、送ったアルバムの URL が付く
  assert.equal(jdContentId('https://bunkr.si/a/Alb1'), null);
  assert.equal(jdContentId('https://bunkr.si/a/Alb1?x=1', createSites({})), 'https://bunkr.si/a/Alb1');
  assert.equal(jdContentId(undefined), null);
});

test('見届ける時の ID から、開く・送り直す URL に戻せる', () => {
  for (const url of ['https://gofile.io/d/Aaa111', 'https://bunkr.si/a/Alb1']) {
    assert.equal(watchUrl(watchIdFromUrl(url, createSites({}))!), url);
  }
});

test('linksOf: JD2 が URL の後ろを外したり短く書き直したりしていても、送ったものと結び付ける', () => {
  const sites = createSites({ 'mediafire.com': ['https?://(?:www\\.)?mediafire\\.com/(?:file/)?([A-Za-z0-9]+).*'] });
  const base = 'https://www.mediafire.com/file';
  const map = linksByContent(
    [`${base}/abc123def456/file`, `${base}/zzz999zzz999/file`, 'https://bunkr.si/a/abc123def456'].map((url, uuid) => ({
      uuid,
      url,
    })),
    sites,
  );
  const uuids = (id: string) => linksOf(map, id, sites).map((l) => l.uuid);
  assert.deepEqual(uuids(`${base}/abc123def456/x.zip/file`), [0]);
  assert.deepEqual(uuids(`${base}/zzz999zzz999/file?dkey=1`), [1]);
  assert.deepEqual(uuids(`${base}/other000other/x.zip/file`), []);
  // Gofile は ID がぴったり同じものだけ
  assert.deepEqual(uuids('abc123def456'), []);
});

test('linksOf: 1 つの送信に当たる ID が 2 つ以上あれば全部、一覧の順に返す。別のコンテンツと大文字小文字の違いは混ぜない', () => {
  const sites = createSites({ 'long.example': ['https?://long\\.example/.+'] });
  const base = 'https://long.example';
  const listed = [
    `${base}/Part02`, // 送った URL では、後の方に出てくる言葉
    `${base}/Album1/Other99`,
    `${base}/album1`,
    `${base}/files`, // ID らしい言葉がない
    `${base}/Album1/files`,
    `${base}/Part02`,
    'https://bunkr.si/a/Album1',
  ];
  const map = linksByContent(
    listed.map((url, uuid) => ({ uuid, url })),
    sites,
  );
  const uuids = linksOf(map, `${base}/files/Album1/files/Part02`, sites).map((l) => l.uuid);
  assert.deepEqual(uuids, [0, 5, 4]);
});

// 見届けを間違えると、落とし終える前に知らせたり、「確かめられなかった」に入れたりする。速い探し方（当たらない URL を先に外し、索引で引く）が、
// 決まりどおりの探し方（全部見分けて、端から見比べる）と同じ答え・同じ順番になることを、作り物の一覧で突き合わせる
test('sitesFor・linksOf: 全部見分けて見比べた時と、答えも順番も同じ', () => {
  const sites = createSites({
    'long.example': ['https?://(?:www\\.)?long\\.example/.+'],
    // 言葉の途中で切れる・その先を見る（切った後の URL では見分けられない）形
    'cut.example': ['https?://cut\\.example/[a-z]+/[A-Za-z0-9]+', 'https?://cut\\.example/f/[A-Za-z0-9]+(?=/)'],
    // ドメインだけで終わる形（言葉では決められない）
    'host.example': ['https?://host\\.example'],
    'any.example': ['https?://(?:\\w+\\.)*any\\d\\.example/.*?([A-Z0-9]{6,})'],
  });
  const slow = (map: ReadonlyMap<string, JdLink[]>, id: string): JdLink[] => {
    const site = sites.match(id)?.site;
    const near = [...map].filter(([key]) => isShortened(id, key) && sites.match(key)?.site === site);
    return map.get(id) ?? (site ? (map.get(id.replace(/[?#].*$/, '')) ?? near.flatMap(([, links]) => links)) : []);
  };
  let seed = 1;
  const pick = <T>(from: T[]): T => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    return from[(seed >>> 16) % from.length]!;
  };
  const words = [
    'file',
    'あ',
    'Folder1',
    'Album1',
    'album1',
    'ALBUM1',
    'Album1x',
    'Part02',
    'constructor',
    'abcdef',
    'My-Zip1',
    'a',
  ];
  const hosts = [
    'long.example',
    'long.example',
    'www.long.example',
    'cut.example',
    'cut.example',
    'any1.example',
    'host.example',
    'bunkr.zz',
    'gofile.io',
  ];
  const makeUrl = () => {
    const path = Array.from({ length: pick([1, 2, 2, 3, 4]) }, () => pick(words) + pick(['/', '/', '/', '?k=', '#', '.']));
    return `https://${pick(hosts)}/${pick(['', 'a/', 'f/', 'd/'])}${path.join('')}`;
  };
  let rewritten = 0;
  for (let round = 0; round < 600; round++) {
    const links = Array.from({ length: 30 }, (_, uuid) => ({ uuid, url: pick(['', '', 'directhttp://']) + makeUrl() }));
    const ids = Array.from({ length: 1 + (round % 10) }, () => watchIdFromUrl(makeUrl(), sites)).filter((id) => id !== null);
    const all = linksByContent(links, sites);
    const near = sitesFor(ids, sites);
    const map = linksByContent(links, near);
    for (const id of ids) {
      const found = linksOf(map, id, near);
      assert.deepEqual(found, slow(all, id), `${round} 通り目: ${id}`);
      if (found.length && !map.has(id)) rewritten++;
    }
  }
  assert.ok(rewritten > 100, `書き直された形で見つかったものが少なすぎる（${rewritten} 件）`);
});

test('sitesFor: 一覧の URL の書き方が違っても（日本語のまま・% の形など）、待ちに当たるものは外さない', () => {
  const sites = createSites({ 'long.example': ['https?://long\\.example/.+'] });
  const id = watchIdFromUrl('https://long.example/旅行', sites)!;
  const near = sitesFor([id], sites);
  const urls = ['旅行', '%E6%97%85%E8%A1%8C', 'x/../旅行', '旅行2', '別の旅行'].map((path) => `https://long.example/${path}`);
  const map = linksByContent(
    urls.map((url, uuid) => ({ uuid, url })),
    near,
  );
  assert.deepEqual(
    linksOf(map, id, near).map((l) => l.uuid),
    [0, 1, 2],
  );
});

test('見届けの計算は、件数 × 件数にならない（見分けるのは待ちに当たる URL を 1 回ずつ、一覧を端から見るのは待ちが何件でも 1 回）', () => {
  const real = createSites({ 'long.example': ['https?://long\\.example/.+'] });
  const matched: string[] = [];
  const counting: Pick<Sites, 'match'> = {
    match: (url) => {
      matched.push(url!);
      return real.match(url);
    },
  };
  const listed = (i: number) => `https://long.example/Album${i}/file`;
  const ids = Array.from({ length: 50 }, (_, i) => `https://long.example/Album${i + 100}/name/file`);
  const sites = sitesFor(ids, counting);
  const map = linksByContent(
    Array.from({ length: 900 }, (_, uuid) => ({ uuid, url: listed(100 + (uuid % 300)) })),
    sites,
  );
  assert.deepEqual(matched.toSorted(), Array.from({ length: 50 }, (_, i) => listed(i + 100)).toSorted());

  let walks = 0;
  const walk = <T>(from: T): T => {
    walks++;
    return from;
  };
  const counted: ReadonlyMap<string, JdLink[]> = Object.assign(new Map(map), {
    keys: () => walk(map.keys()),
    values: () => walk(map.values()),
    entries: () => walk(map.entries()),
    forEach: (fn: Parameters<typeof map.forEach>[0]) => walk(map).forEach(fn),
    [Symbol.iterator]: () => walk(map[Symbol.iterator]()),
  });
  for (const id of [...ids, ...ids]) assert.equal(linksOf(counted, id, sites).length, 3);
  assert.equal(walks, 1);
  assert.equal(new Set(matched).size, matched.length); // 送った側も、見つかった側も 1 回ずつ
});

test('linksByContent: ID ごとにまとめ、Gofile でないリンクは入れない', () => {
  const m = linksByContent([
    { uuid: 1, url: url('Aaa111') },
    { uuid: 2, url: 'https://example.com/a.zip' },
    { uuid: 3, url: url('Bbb222') },
    { uuid: 4, url: url('Aaa111') },
    { uuid: 5 },
  ]);
  assert.deepEqual([...m.keys()], ['Aaa111', 'Bbb222']);
  assert.deepEqual(
    m.get('Aaa111')?.map((l) => l.uuid),
    [1, 4],
  );
});

// ---- 済みにする ----
test('decidePending: 全部完了して、前の回と数が同じなら済み（最初に見た回は待つ）', () => {
  const r1 = decidePending(fresh(), [fin(1), fin(2)], 0, T0 + MIN);
  assert.equal(r1.verdict, 'wait');
  assert.equal(r1.next.seenAt, T0 + MIN);
  const r2 = decidePending(r1.next, [fin(1), fin(2)], 0, T0 + 2 * MIN);
  assert.equal(r2.verdict, 'done');
});

test('decidePending: 動いている・止められた・失敗・途中で切れたリンクがあれば待つ', () => {
  for (const other of [
    active(2),
    active(2, 10, { enabled: false }),
    { ...fin(2), statusIconKey: 'false' },
    { ...fin(2), bytesLoaded: 5 },
  ]) {
    const r = run([
      { downloads: [fin(1), other], at: T0 + MIN },
      { downloads: [fin(1), other], at: T0 + 2 * MIN },
      { downloads: [fin(1), other], at: T0 + 3 * MIN },
    ]);
    assert.equal(r.verdict, 'wait', JSON.stringify(other));
  }
});

test('decidePending: リンクグラバーに残りがある間は待つ', () => {
  const r = run([
    { downloads: [fin(1)], grabbed: 1, at: T0 + MIN },
    { downloads: [fin(1)], grabbed: 1, at: T0 + 2 * MIN },
  ]);
  assert.equal(r.verdict, 'wait');
});

test('decidePending: リンクが増えた回は待つ（JD2 がまだ足している途中かもしれない）', () => {
  const r = run([
    { downloads: [fin(1)], at: T0 + MIN },
    { downloads: [fin(1), fin(2)], at: T0 + 2 * MIN },
  ]);
  assert.equal(r.verdict, 'wait');
  assert.equal(decidePending(r.entry, [fin(1), fin(2)], 0, T0 + 3 * MIN).verdict, 'done');
});

// ---- 送る前から JD2 にあったリンク ----
const old = (link: JdLink): JdLink => ({ ...link, addedDate: T0 - MIN });
const added = (link: JdLink): JdLink => ({ ...link, addedDate: T0 + 1 });

test('decidePending: 送る前からあった完了だけでは済みにせず、10 分たっても新しいリンクが出なければ外す', () => {
  const r = run([
    { downloads: [old(fin(1))], at: T0 + MIN },
    { downloads: [old(fin(1))], at: T0 + 2 * MIN },
    { downloads: [old(fin(1))], at: T0 + NOT_SEEN_MS - 1 },
  ]);
  assert.equal(r.verdict, 'wait');
  assert.equal(decidePending(r.entry, [old(fin(1))], 0, T0 + NOT_SEEN_MS).verdict, 'drop');
  // 一覧から消えても、同じ
  assert.equal(decidePending(r.entry, [], 0, T0 + NOT_SEEN_MS - 1).verdict, 'wait');
});

test('decidePending: 送ってから入ったリンクが 1 つでもあれば、全部完了で済みにする（消えた後も覚えている）', () => {
  const both = [old(fin(1)), added(fin(2))];
  assert.equal(
    run([
      { downloads: both, at: T0 + MIN },
      { downloads: both, at: T0 + 2 * MIN },
    ]).verdict,
    'done',
  );
  assert.equal(
    run([
      { downloads: both, at: T0 + MIN },
      { downloads: [old(fin(1))], at: T0 + 2 * MIN },
    ]).verdict,
    'done',
  );
});

test('decidePending: 送る前からのリンクだけでも、リンクグラバーに残りがある間は 10 分を過ぎても待つ', () => {
  assert.equal(decidePending(fresh(), [old(fin(1))], 1, T0 + NOT_SEEN_MS + MIN).verdict, 'wait');
});

test('decidePending: 送る前からあった失敗・停止中のリンクは、今回送った分の完了を止めない。動いているものは待つ', () => {
  for (const before of [
    active(1, 10, { statusIconKey: 'false' }),
    active(1, 10, { enabled: false }),
    { ...fin(1), bytesLoaded: 5 },
  ]) {
    const both = [old(before), added(fin(2))];
    const r = run([
      { downloads: both, at: T0 + MIN },
      { downloads: both, at: T0 + 2 * MIN },
    ]);
    assert.equal(r.verdict, 'done', JSON.stringify(before));
  }
  const running = [old(active(1)), added(fin(2))];
  assert.equal(
    run([
      { downloads: running, at: T0 + MIN },
      { downloads: running, at: T0 + 2 * MIN },
    ]).verdict,
    'wait',
  );
});

// ---- 待っている間の送り直し ----
test('startPending: 失敗していたら新しく数え直し、進んでいれば続けて、時間切れだけ数え直す', () => {
  assert.deepEqual(startPending(undefined, 'なまえ', T0), { name: 'なまえ', sentAt: T0, links: {} });
  const failed: PendingEntry = { name: 'x', sentAt: T0, links: {}, state: 'failed', failNoticed: true };
  assert.deepEqual(startPending(failed, null, T0 + MIN), { name: 'x', sentAt: T0 + MIN, links: {} });
  const going: PendingEntry = { sentAt: T0, links: {}, state: 'looking' };
  const next = startPending(going, null, T0 + 9 * MIN);
  assert.equal(next.sentAt, T0);
  const r = decidePending(next, [], 0, T0 + NOT_SEEN_MS + MIN);
  assert.equal(r.verdict, 'wait');
  assert.equal(decidePending(r.next, [], 0, T0 + 9 * MIN + NOT_SEEN_MS).verdict, 'drop');
});

// ---- 一覧に出てこない ----
test('decidePending: 一度も一覧に出ないまま 10 分たったら外す（済みにしない）', () => {
  assert.equal(decidePending(fresh(), [], 0, T0 + NOT_SEEN_MS - 1).verdict, 'wait');
  assert.equal(decidePending(fresh(), [], 0, T0 + NOT_SEEN_MS).verdict, 'drop');
});

test('decidePending: リンクグラバーにある間は 10 分を過ぎても待つ', () => {
  const r = run([
    { downloads: [], grabbed: 3, at: T0 + MIN },
    { downloads: [], grabbed: 3, at: T0 + NOT_SEEN_MS + MIN },
  ]);
  assert.equal(r.verdict, 'wait');
});

// ---- 途中で一覧から消えた ----
test('decidePending: 完了を見届けた後に消えた（JD2 の「完了したら削除」）は、そのまま済み', () => {
  const r = run([
    { downloads: [fin(1), fin(2)], at: T0 + MIN },
    { downloads: [], at: T0 + 2 * MIN },
  ]);
  assert.equal(r.verdict, 'done');
});

test('decidePending: 1 つずつ消えても、全部完了なら済み', () => {
  const r = run([
    { downloads: [fin(1), active(2, 90)], at: T0 + MIN },
    { downloads: [active(2, 95)], at: T0 + 2 * MIN },
    { downloads: [fin(2)], at: T0 + 3 * MIN },
    { downloads: [], at: T0 + 4 * MIN },
  ]);
  assert.equal(r.verdict, 'done');
});

test(`decidePending: 完了前に消えたリンクは、${MISSING_CHECKS} 回続けて消えていたら量で判断する`, () => {
  // 最後に見た速さなら、消えるまでに受け取れた → 済み
  const fast = run([
    { downloads: [active(1, 90, { speed: 10 })], at: T0 + MIN },
    { downloads: [active(1, 95, { speed: 10 })], at: T0 + 2 * MIN },
    { downloads: [], at: T0 + 3 * MIN },
    { downloads: [], at: T0 + 4 * MIN },
  ]);
  assert.equal(fast.verdict, 'done');
  // 止まっていた（手で消した）→ 外す（済みにしない）
  const stopped = run([
    { downloads: [active(1, 10)], at: T0 + MIN },
    { downloads: [active(1, 10)], at: T0 + 2 * MIN },
    { downloads: [], at: T0 + 3 * MIN },
    { downloads: [], at: T0 + 4 * MIN },
  ]);
  assert.equal(stopped.verdict, 'drop');
});

test('decidePending: 1 回だけ一覧が空で返っても（JD2 の起動直後など）、また出てくれば続ける', () => {
  const r = run([
    { downloads: [active(1, 10)], at: T0 + MIN },
    { downloads: [], at: T0 + 2 * MIN },
    { downloads: [active(1, 20)], at: T0 + 3 * MIN },
  ]);
  assert.equal(r.verdict, 'wait');
  assert.equal(r.entry.missing, undefined);
  assert.equal(decidePending(r.entry, [fin(1)], 0, T0 + 4 * MIN).verdict, 'done');
});

test('decidePending: 数秒の間に続けて消えて見えただけでは、決めない', () => {
  const r = run([
    { downloads: [active(1, 10)], at: T0 + MIN },
    { downloads: [], at: T0 + 2 * MIN },
    { downloads: [], at: T0 + 2 * MIN + 3_000 },
  ]);
  assert.equal(r.verdict, 'wait');
  assert.equal(decidePending(r.entry, [], 0, T0 + 3 * MIN).verdict, 'drop');
});

test('decidePending: 7 日を超えたら外す', () => {
  const r = run([{ downloads: [active(1)], at: T0 + MIN }]);
  assert.equal(decidePending(r.entry, [active(1)], 0, T0 + PENDING_MAX_MS + 1).verdict, 'drop');
});

test('finishedBeforeMissing: 完了していた・量が足りる・速さで届く → true、大きさが分からない → false', () => {
  const seen = { bytes: 50, total: 100, speed: 0, at: T0, running: true, done: false };
  assert.equal(finishedBeforeMissing({ ...seen, done: true }, T0), true);
  assert.equal(finishedBeforeMissing({ ...seen, bytes: 100 }, T0), true);
  assert.equal(finishedBeforeMissing({ ...seen, speed: 1 }, T0 + 25_000), true); // 50 + 1×25 秒×2
  assert.equal(finishedBeforeMissing({ ...seen, speed: 1 }, T0 + 10_000), false);
  assert.equal(finishedBeforeMissing({ ...seen, speed: 100, running: false }, T0 + MIN), false);
  assert.equal(finishedBeforeMissing({ ...seen, total: 0, bytes: 100 }, T0), false);
});

test('pendingState: 失敗を優先し、送る前からあったリンクは見ない', () => {
  assert.equal(pendingState(T0, [], 0), 'looking');
  assert.equal(pendingState(T0, [], 2), 'grabbed');
  assert.equal(pendingState(T0, [fin(1), active(2)], 0), 'active');
  assert.equal(pendingState(T0, [fin(1), active(2, 10, { enabled: false })], 0), 'held');
  assert.equal(pendingState(T0, [active(1), active(2, 10, { statusIconKey: 'false' })], 1), 'failed');
  assert.equal(pendingState(T0, [{ ...fin(1), bytesLoaded: 5 }], 0), 'failed');
  assert.equal(pendingState(T0, [old(active(1, 10, { statusIconKey: 'false' }))], 0), 'looking');
});

// ---- 接続先 ----
test('checkJdUrl: 127.0.0.1・localhost の http だけ。空は見届けない', () => {
  assert.deepEqual(checkJdUrl(''), { ok: true, url: '' });
  assert.deepEqual(checkJdUrl(' 127.0.0.1:3128 '), { ok: true, url: 'http://127.0.0.1:3128' });
  assert.deepEqual(checkJdUrl('http://localhost:3128/'), { ok: true, url: 'http://localhost:3128' });
  for (const bad of [
    'https://127.0.0.1:3128',
    'http://192.168.0.2:3128',
    'http://127.0.0.1:3128/jd',
    'http://[x',
    'http://a:b@127.0.0.1',
  ]) {
    assert.equal(checkJdUrl(bad).ok, false, bad);
  }
});

test('capDropped: 30 日を過ぎたものと、200 件を超えた古いものを落とす', () => {
  const entry = (at: number) => ({ why: 'gone' as const, at });
  const now = T0 + DROPPED_TTL;
  assert.deepEqual(Object.keys(capDropped({ Old111: entry(T0), New111: entry(T0 + 1) }, now)), ['New111']);
  const many = Object.fromEntries(Array.from({ length: DROPPED_MAX + 5 }, (_, i) => [`Id${i}`, entry(now - i)]));
  const kept = Object.keys(capDropped(many, now));
  assert.equal(kept.length, DROPPED_MAX);
  assert.equal(kept[0], 'Id0');
});
