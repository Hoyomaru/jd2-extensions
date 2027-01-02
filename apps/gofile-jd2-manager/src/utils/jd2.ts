// JD2（JDownloader 2）で落とし終えたかの見届けで使う、決まりごとと判定（chrome API も JD2 も触らない）。
// JD2 を呼ぶのは src/background/jd2.ts、記録を書くのは src/background/done.ts。
// 考え方は linkex-jd2-manager の src/shared/jd2-status.ts・jd-watch.ts・jd-url.ts と同じ（書き写して、この拡張機能に合わせた）
import { receivedBeforeGone } from '../../../../packages/jd2-common/src/links.ts';
import { LOCAL_HOSTS } from '../../../../packages/jd2-common/src/origin-rule.ts';
import { contentIdFromUrl, isContentId } from './gofile';
import { isIdWord, isShortened, type SiteMatch, type Sites, urlWords } from './sites';

// 送ったのに、JD2 の一覧（ダウンロード一覧・リンクグラバー）にこの時間たっても出てこなければ、待ちから外す（済みにしない）
export const NOT_SEEN_MS = 10 * 60_000;
// 待ちがこの時間を超えたら、待ちから外す（済みにしない）
export const PENDING_MAX_MS = 7 * 86_400_000;
// 見えていたリンクが一覧から消えた時、この回数続けて消えていたら判断する
// （JD2 の起動直後などは、一覧が一時的に空で返ることがあるため）
export const MISSING_CHECKS = 2;
// 回数だけだと、送った直後の確認と 1 分ごとの確認が続いた時に数秒で決めてしまうので、この時間も消えたままなのを待つ
export const MISSING_MS = 50_000;

// JD2 の一覧（downloadsV2/queryLinks・linkgrabberv2/queryLinks）の 1 件。頼んだ項目だけが入る
export interface JdLink {
  uuid: number;
  url?: string;
  // JD2 に足された時刻（ミリ秒）
  addedDate?: number;
  bytesLoaded?: number;
  bytesTotal?: number;
  speed?: number;
  finished?: boolean;
  running?: boolean;
  enabled?: boolean;
  skipped?: boolean;
  status?: string;
  statusIconKey?: string;
}

/**
 * JD2 のダウンロード一覧のリンクを、こちらから見た状態にまとめる。
 * - done: 完了
 * - truncated: JD2 は完了にしたが、受け取った量が全体に足りない（途中で切られて、受け取れた分で完了にされた）
 * - failed: JD2 があきらめた（エラーで止まった）。JD2 で再試行されることもある
 * - held: 無効にされた・スキップされた（利用者が JD2 で操作した、など）
 * - active: 待ち・ダウンロード中・JD2 が自分で再試行するまでの待ち時間
 */
export type JdLinkState = 'done' | 'truncated' | 'failed' | 'held' | 'active';

export function jdLinkState(link: JdLink): JdLinkState {
  if (link.finished) {
    // 完了した後も、アイコンは変わる（自動の解凍で extract・extract_ok・extract_error、ほかの所から取れたときは true-orange）。
    // どれもファイルは受け取り終えているので、失敗のアイコン（false）のときだけ失敗とみなす
    if (link.statusIconKey === 'false') return 'failed';
    const total = link.bytesTotal ?? -1;
    return total > 0 && (link.bytesLoaded ?? 0) < total ? 'truncated' : 'done';
  }
  if (link.statusIconKey === 'false') return 'failed';
  if (link.enabled === false || link.skipped) return 'held';
  return 'active';
}

// 見届ける時の ID。Gofile は contentId、ほかのサイトは URL（JD2 のプラグインが読み取る部分）。
// Gofile の ID には記号の : が入らないので、混ざらない
export const watchIdFromUrl = (url: string | null | undefined, sites?: Pick<Sites, 'match'>): string | null =>
  contentIdFromUrl(url) ?? sites?.match(url)?.id ?? null;
export const watchUrl = (id: string): string => (isContentId(id) ? `https://gofile.io/d/${id}` : id);

// JD2 のリンクの URL から、送ったコンテンツの ID を取り出す。
// Gofile のリンクは、送ったフォルダの URL（https://gofile.io/d/<contentId>）のまま一覧に入る。
// ほかのサイトも同じで、アルバムやフォルダの中のファイルには、送ったアルバムの URL が付く。
// JD2 は directhttp:// を付けて持つこともあるので、外してから見る
export const jdContentId = (url: string | undefined, sites?: Pick<Sites, 'match'>): string | null =>
  url ? watchIdFromUrl(url.replace(/^directhttp:\/\//i, ''), sites) : null;

// コンテンツの ID → JD2 のリンク。作った後に ID を足したり消したりしない（下の索引が合わなくなる）
export type LinksByContent = ReadonlyMap<string, JdLink[]>;

// JD2 の一覧を、コンテンツの ID ごとにまとめる（見分けられないリンクは入れない）。
// sites は、Gofile のほかのサイトを待っている時だけ渡す（一覧が長い時に、余計に調べないため）
export function linksByContent(links: JdLink[], sites?: Pick<Sites, 'match'>): LinksByContent {
  const map = new Map<string, JdLink[]>();
  for (const l of links) {
    const id = jdContentId(l.url, sites);
    if (!id) continue;
    const list = map.get(id);
    if (list) list.push(l);
    else map.set(id, [l]);
  }
  return map;
}

// 送ったコンテンツのリンク。Gofile のほかのサイトでは、JD2 が URL の後ろ（? や #）を外したり、短く書き直したりすることがあるので、
// 同じ ID がなければ、その形でも探す
export function linksOf(map: LinksByContent, id: string, sites?: Pick<Sites, 'match'>): JdLink[] {
  const exact = map.get(id);
  const site = exact || isContentId(id) ? undefined : sites?.match(id)?.site;
  if (exact || !site) return exact ?? [];
  const cut = map.get(id.replace(/[?#].*$/, ''));
  if (cut) return cut;
  const index = wordIndex(map);
  return [...new Set(urlWords(id))]
    .flatMap((w) => index.get(w) ?? [])
    .filter(({ key }) => isShortened(id, key) && sites?.match(key)?.site === site)
    .sort((a, b) => a.at - b.at)
    .flatMap(({ key }) => map.get(key)!);
}

// 一覧の ID を、中の言葉から引く索引（待ちの 1 件ごとに一覧を全部見比べると、件数 × 件数の時間がかかるため）。
// 短く書き直された URL の言葉は、全部が送った URL にもある（isShortened）。だから 1 つの ID は、どれか 1 つの言葉で引ければよい。
// どの URL にもある言葉（file など）では絞れないので、一覧の中でいちばん少ない言葉にする。at は一覧に出てきた順。
// 一覧 1 つにつき、初めて要る時に 1 回だけ作り、一覧が捨てられるといっしょに消える
type WordIndex = Map<string, { key: string; at: number }[]>;
const wordIndexes = new WeakMap<LinksByContent, WordIndex>();
function wordIndex(map: LinksByContent): WordIndex {
  const made = wordIndexes.get(map);
  if (made) return made;
  const index: WordIndex = new Map();
  const keys = [...map.keys()].map((key, at) => ({ key, at, words: urlWords(key) }));
  const counts = new Map<string, number>();
  for (const { words } of keys) for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  for (const { key, at, words } of keys) {
    if (!words.length) continue;
    const word = words.reduce((a, b) => (counts.get(b)! < counts.get(a)! ? b : a));
    const list = index.get(word);
    if (list) list.push({ key, at });
    else index.set(word, [{ key, at }]);
  }
  wordIndexes.set(map, index);
  return index;
}

/**
 * 見届け 1 回の間だけ使う、サイトの見分け（ids は待っているもの全部の ID）。答えは覚えておき、同じ URL を 2 度調べない。
 * 1 件の見分けには数十マイクロ秒かかり（ドメインで絞れない形が数百ある）、JD2 の一覧は数万件になることがあるので、
 * どの待ちにも当たらない URL は、見分けずに null にする。
 * 見分けた ID は URL の先頭からの一部なので、linksOf が待ちと結び付ける URL には、次のどちらかで始まる言葉が必ずある
 * （言葉の途中で切れる形もあるので、「始まる」で比べる）
 * - ID が同じ・後ろを外しただけ：待ちの ID の、? か # より前にある言葉（どれでもよいので、いちばん長いもの）
 * - 短く書き直された：待ちの ID の、ID らしい言葉のどれか
 */
export function sitesFor(ids: string[], sites: Pick<Sites, 'match'>): Pick<Sites, 'match'> {
  const heads = new Set<string>();
  let all = false; // 言葉で決められない ID が待ちにある。全部見分ける
  for (const id of ids) {
    if (isContentId(id)) continue;
    const words = urlWords(id.replace(/[?#].*$/, ''));
    if (!words.length || !/^https?:\/\//.test(id)) all = true;
    else heads.add(words.reduce((a, b) => (b.length > a.length ? b : a)));
    for (const w of urlWords(id)) if (isIdWord(w)) heads.add(w);
  }
  const lengths = [...new Set([...heads].map((w) => w.length))];
  const isNear = (url: string) =>
    all || (URL.canParse(url) && urlWords(new URL(url).href).some((w) => lengths.some((n) => heads.has(w.slice(0, n)))));
  const known = new Map<string, SiteMatch | null>();
  return {
    match: (url) => {
      if (!url) return null;
      let m = known.get(url);
      if (m === undefined) {
        m = isNear(url) ? sites.match(url) : null;
        known.set(url, m);
      }
      return m;
    },
  };
}

// 最後に JD2 の一覧で見た、1 つのリンクの様子（消えた時の判断に使う）
export interface SeenLink {
  bytes: number;
  // 全体の大きさ（分からなければ 0）
  total: number;
  // バイト/秒
  speed: number;
  at: number;
  // 動いていたか（無効・スキップ・止められていたら false）
  running: boolean;
  // 最後に見た時、完了していたか。送る前からあったリンク（old）は、失敗・停止中のものも true にする
  // （前に失敗して残っているリンクが、今回送った分の完了を止めないように）
  done: boolean;
  // 送る前から JD2 にあったか（前に落とした分など）
  old?: boolean;
}

// storage.local の jdPending（JD2 で落とし終えるのを待っているコンテンツ）の 1 件
export interface PendingEntry {
  // コンテンツの名前（送ったタブのタイトルから。分からなければ無し）。知らせに出す
  name?: string;
  // 送った時の保存先（空 = JD2 の既定）。もう一度送る時に、同じ所へ送る
  dir?: string;
  // 送り始めた時刻（これより前に JD2 に足されたリンクは、今回送った分ではない）
  sentAt: number;
  // 待っている間にもう一度送った時刻。時間切れはここから数え直す
  resentAt?: number;
  // 一覧（ダウンロード一覧かリンクグラバー）で最初に見た時刻
  seenAt?: number;
  // 見えていたリンクが、続けて何回消えていたかと、最初に消えていた時刻
  missing?: number;
  missingSince?: number;
  // ダウンロード一覧で見たリンク（キーは JD2 のリンクの ID）
  links: Record<string, SeenLink>;
  // 最後に見た様子（ポップアップの一覧に出す。まだ見ていなければ無し）
  state?: PendingState;
  // JD2 で失敗したことを、もう知らせた（1 回の送信で 1 回だけ知らせる）
  failNoticed?: boolean;
}
export type PendingRecord = Record<string, PendingEntry>;

/**
 * 一覧から消えたリンクが、消える前に受け取り終えていたと言えるか。
 * 最後に見た時に完了していた・最後に見た量で足りている・最後に見た速さなら消えるまでに受け取れた、なら true。
 * 大きさが分からない時は確かめられないので false（済みにしない側に倒す）
 */
export function finishedBeforeMissing(seen: SeenLink, now: number): boolean {
  if (seen.done) return true;
  if (seen.total <= 0) return false;
  return receivedBeforeGone(seen, seen.total, now);
}

// 送る前から JD2 にあったリンクか。JD2 が足した時刻を返さない時は、今回送った分とみなす
const isOld = (l: JdLink, sentAt: number): boolean => !!l.addedDate && l.addedDate < sentAt;

const seenOf = (l: JdLink, now: number, sentAt: number): SeenLink => {
  const state = jdLinkState(l);
  const old = isOld(l, sentAt);
  return {
    bytes: l.bytesLoaded ?? 0,
    total: Math.max(l.bytesTotal ?? 0, 0),
    speed: l.speed ?? 0,
    at: now,
    running: !!l.running,
    done: old ? state !== 'active' : state === 'done',
    ...(old ? { old: true } : {}),
  };
};

/**
 * 送れた時の、待ちの始め方（sentAt は送り始めた時刻）。
 * もう待っているなら、見えているリンクはその待ちの分なので続ける（時間切れだけ、送り直した時から数え直す）。
 * JD2 で失敗していた時は、送り直した分だけを見届ける（残っている失敗したリンクは、前からあったものとして扱う）
 */
export function startPending(prev: PendingEntry | undefined, name: string | null, sentAt: number, dir?: string): PendingEntry {
  const to = dir === undefined ? {} : { dir };
  if (prev && prev.state !== 'failed') return { ...prev, ...to, resentAt: sentAt };
  const known = name ?? prev?.name;
  return { ...(known ? { name: known } : {}), ...to, sentAt, links: {} };
}

// 待っているコンテンツの、JD2 での様子
export type PendingState = 'looking' | 'grabbed' | 'active' | 'held' | 'failed';
export const PENDING_LABELS: Record<PendingState, string> = {
  looking: '確認中',
  grabbed: 'リンクグラバー',
  active: '落とし中',
  held: '停止中',
  failed: '失敗あり',
};

// JD2 の一覧から、待っているコンテンツの様子を 1 つにまとめる。失敗が 1 つでもあれば failed。
// 送る前から JD2 にあったリンク（前に失敗した分など）は、今回送った分ではないので見ない
export function pendingState(sentAt: number, downloads: JdLink[], grabbed: number): PendingState {
  const states = downloads.filter((l) => !isOld(l, sentAt)).map(jdLinkState);
  if (states.some((s) => s === 'failed' || s === 'truncated')) return 'failed';
  if (grabbed) return 'grabbed';
  if (!states.length) return 'looking';
  return states.includes('held') && !states.includes('active') ? 'held' : 'active';
}

// 待ちから外した理由：7 日たった / 落とし終える前に一覧から消えた / 一覧に出てこなかった
export type DropReason = 'expired' | 'gone' | 'notSeen';
export type PendingVerdict = 'done' | 'drop' | 'wait';
export const DROP_TEXT: Record<DropReason, string> = {
  expired: '7 日たっても落とし終えませんでした',
  gone: '落とし終える前に、JD2 の一覧から消えました',
  notSeen: '送ってから 10 分たっても、JD2 の一覧に出てきませんでした',
};

// storage.local の jdDropped（落とし終えたのを確かめられず、待ちから外したコンテンツ）の 1 件。
// 通知を見逃しても、どれを取り直せばよいか分かるように残す
export interface DroppedEntry {
  name?: string;
  dir?: string;
  why: DropReason;
  // 待ちから外した時刻
  at: number;
}
export type DroppedRecord = Record<string, DroppedEntry>;
export const DROPPED_MAX = 200;
export const DROPPED_TTL = 30 * 86_400_000;

// 古いもの（DROPPED_TTL を過ぎた・DROPPED_MAX を超えた分）を落とす
export const capDropped = (all: DroppedRecord, now: number): DroppedRecord =>
  Object.fromEntries(
    Object.entries(all)
      .filter(([, e]) => now - e.at < DROPPED_TTL)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, DROPPED_MAX),
  );

/**
 * 待っているコンテンツ 1 件を、JD2 の一覧で見た様子からどうするか決める。
 * - downloads: ダウンロード一覧のうち、このコンテンツのリンク
 * - grabbed: リンクグラバーにある、このコンテンツのリンクの数
 * done: 済みにする / drop: 待ちから外す（済みにしない） / wait: 待ちのまま（next を覚える）
 */
export function decidePending(
  entry: PendingEntry,
  downloads: JdLink[],
  grabbed: number,
  now: number,
): { verdict: PendingVerdict; why?: DropReason; next: PendingEntry } {
  const wait = (next: PendingEntry) => ({ verdict: 'wait' as const, next });
  const countFrom = entry.resentAt ?? entry.sentAt;
  if (now - countFrom > PENDING_MAX_MS) return { verdict: 'drop', why: 'expired', next: entry };

  const seenAt = entry.seenAt ?? (downloads.length || grabbed ? now : undefined);
  const known = Object.keys(entry.links);
  const current = new Set(downloads.map((l) => String(l.uuid)));
  const gone = known.filter((id) => !current.has(id));

  // 完了を見届ける前に消えたリンクがある。続けて消えていたら、最後に見た様子で受け取り終えていたかを見る
  // （受け取り終えていないものが 1 つでもあれば、済みにしない）。完了を見届けてから消えたもの
  // （JD2 の「完了したダウンロードを削除」）は、そのまま完了として数える
  const goneEarly = gone.filter((id) => !entry.links[id]!.done);
  if (goneEarly.length) {
    const missing = (entry.missing ?? 0) + 1;
    const missingSince = entry.missingSince ?? now;
    if (missing < MISSING_CHECKS || now - missingSince < MISSING_MS) {
      const links = { ...entry.links, ...seenAll(downloads, now, entry.sentAt) };
      return wait({ ...entry, ...(seenAt ? { seenAt } : {}), missing, missingSince, links });
    }
    if (!goneEarly.every((id) => finishedBeforeMissing(entry.links[id]!, missingSince)))
      return { verdict: 'drop', why: 'gone', next: entry };
  }
  // 消えたリンクは（受け取り終えていたので）完了として覚えておく
  const links: Record<string, SeenLink> = {};
  for (const id of gone) links[id] = { ...entry.links[id]!, done: true };
  Object.assign(links, seenAll(downloads, now, entry.sentAt));
  const next: PendingEntry = {
    ...(entry.name ? { name: entry.name } : {}),
    ...(entry.dir === undefined ? {} : { dir: entry.dir }),
    sentAt: entry.sentAt,
    ...(entry.resentAt ? { resentAt: entry.resentAt } : {}),
    links,
    ...(seenAt ? { seenAt } : {}),
  };

  if (!downloads.length && !gone.length) {
    // まだダウンロード一覧にない（リンクグラバーにある・JD2 が読み取り中）。一度も見えないまま時間がたったら外す
    if (!grabbed && !known.length && now - Math.max(seenAt ?? 0, countFrom) >= NOT_SEEN_MS)
      return { verdict: 'drop', why: 'notSeen', next };
    return wait(next);
  }
  // リンクグラバーにまだ残っている（一部だけダウンロード一覧へ移した）間は待つ
  if (grabbed) return wait(next);
  // 送る前から JD2 にあったリンクしかない。今回送った分はまだ出てきていないので、済みにしない
  // （前に落とした後で足されたファイルを、落とさないまま済みにしないため）。時間がたっても出てこなければ外す
  if (Object.values(links).every((s) => s.old)) {
    return now - countFrom >= NOT_SEEN_MS ? { verdict: 'drop', why: 'notSeen', next } : wait(next);
  }
  // 全部完了していて、前に見た時から数が変わっていない（JD2 がまだリンクを足している途中ではない）なら済み
  const allDone = Object.values(links).every((s) => s.done);
  const sameCount = known.length === Object.keys(links).length;
  return allDone && sameCount ? { verdict: 'done', next } : wait(next);
}

const seenAll = (downloads: JdLink[], now: number, sentAt: number): Record<string, SeenLink> =>
  Object.fromEntries(downloads.map((l) => [String(l.uuid), seenOf(l, now, sentAt)]));

// ---- JD2 の接続先 ----
// この拡張機能が JD2 を呼べるのは、manifest の host_permissions と、Origin を外す規則（background/origin-rule.ts）が
// 効く http の 127.0.0.1 / localhost だけ。空なら見届けない（送れた時にすぐ済みにする）
export type JdUrlCheck = { ok: true; url: string } | { ok: false; error: string };

export function checkJdUrl(input: string): JdUrlCheck {
  let text = input.trim();
  if (!text) return { ok: true, url: '' };
  // 「127.0.0.1:3128」のように http:// を書き忘れたものは補う
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: `URL として読めません（例：http://127.0.0.1:3128）` };
  }
  if (url.protocol !== 'http:') return { ok: false, error: 'http で書いてください（例：http://127.0.0.1:3128）' };
  if (!LOCAL_HOSTS.includes(url.hostname)) {
    return { ok: false, error: `このパソコンの中（127.0.0.1 か localhost）だけにできます（${url.hostname} は使えません）` };
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || url.username || url.password) {
    return { ok: false, error: 'パスや ? 以降は付けません（例：http://127.0.0.1:3128）' };
  }
  return { ok: true, url: `http://${url.host}` };
}
