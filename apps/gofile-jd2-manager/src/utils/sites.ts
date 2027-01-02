// JD2 が対応しているサイトの見分け方。サイトごとの決まりはここに書かず、JD2 のプラグインが持っている URL の形をそのまま使う
// （JD2 のローカル API の plugins/getAllPluginRegex。取ってきて残すのは src/background/plugins.ts）。
// JD2 が更新されると、新しいサイトやドメインもここに出てくる。chrome API も JD2 も触らない（background・ポップアップ・テストから使う）。
//
// Gofile だけは、ID だけの行や #file= などの決まりがあるので、URL の読み取りは cnl.ts と gofile.ts で行う。

/** サイトの名前（JD2 のプラグインの名前。代表のドメイン）→ URL の形（Java の正規表現） */
export type PluginPatterns = Record<string, string[]>;

export interface SiteMatch {
  /** サイトの名前。ドメインがいくつもあるサイトでも 1 つ（bunkr.cr でも bunkr.si） */
  site: string;
  /** JD2 に渡す URL */
  url: string;
  /** そのうち、プラグインが読み取る部分。JD2 の一覧には、この形で出てくる。いつも url の先頭から（jd2.ts の sitesFor が頼っている） */
  id: string;
  /** 専用のプラグインはなく、ファイルを直接指す URL（….zip など）として受け取られるもの */
  direct: boolean;
}

export interface Sites {
  /** 対応しているサイトの数 */
  size: number;
  /** 対応しているサイトの URL なら、その中身。違えば null */
  match: (url: string | null | undefined) => SiteMatch | null;
  /** 文の中の、対応しているサイトの URL を出てきた順に返す。at は文の中の位置。Gofile は入れない */
  find: (text: string) => (SiteMatch & { at: number })[];
  /** そのサイトのドメイン（ボタンを出す許可を頼む相手） */
  domains: (site: string) => string[];
  /** そのドメインのサイト。分からなければ null */
  siteOfDomain: (domain: string) => string | null;
}

export const GOFILE_SITE = 'gofile.io';
// ファイルを直接指す URL を受けるプラグインの名前。ほかの、名前に点がないもの（ftp・jdlog など）は使わない
const DIRECT_SITE = 'http links';

const BUNKR_DOMAINS =
  'bunkr.si bunkrr.su bunkr.su bunkr.ru bunkr.is bunkr.la bunkrr.ru bunkr.sk bunkr.black bunkr.cat bunkr.media bunkr.ac bunkr.ws bunkr.red bunkr.site bunkrrr.org bunkr.fi bunkr.ci bunkr.ax bunkr.se bunkr.es bunkr.ps bunkr.pk bunkr.ph bunkr.cr bunkr.cx';

/** JD2 から一度も取れていない時に使う分（JD2 のローカル API がオフの時など） */
export const BUILTIN: PluginPatterns = {
  [GOFILE_SITE]: ['https?://(?:www\\.)?gofile\\.io/d/([A-Za-z0-9\\-]+)'],
  'bunkr.si': [
    `https?://(?:www\\.)?(?:${BUNKR_DOMAINS.split(' ')
      .map((d) => `\\Q${d}\\E`)
      .join('|')})/(?:a/[A-Za-z0-9]+|[fdiv]/[^/#?"']+)`,
  ],
};

// JD2 のプラグインがまだ知らない、同じサイトの別のドメイン。知っているドメインに直して渡す（中身は同じ）。
// Bunkr はドメインがよく増える（bunkr.su の転送先の bunkrrr.si も、プラグインの一覧にない）
const ALIASES: [RegExp, string][] = [[/^(?:www\.)?bunkr+\.[a-z]{2,10}$/, 'bunkr.si']];

// ---- Java の正規表現を JavaScript のものにする ----
const escapeRe = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** 使えない形なら null。JD2 と同じく大文字小文字を区別せず、URL の先頭から比べる */
export function toRegExp(source: string): RegExp | null {
  const js = source.replace(/\\Q([\s\S]*?)\\E/g, (_, text: string) => escapeRe(text)).replaceAll('(?i)', '');
  // JavaScript にない書き方（+ を重ねて後戻りさせない指定）は、ふつうの繰り返しに直す
  for (const s of [js, js.replace(/([*+?}])\+/g, '$1')]) {
    try {
      return new RegExp(`^(?:${s})`, 'i');
    } catch {
      /* 次の形で試す */
    }
  }
  return null;
}

// ---- どのドメインの時に試せばよいか ----
// 4,000 以上ある形を URL ごとに全部試すと遅いので、形の中に書いてあるドメインで先に絞る。
// 読み取るのは「https?://（サブドメイン）ドメイン/…」と分かる形だけ。少しでも違えば null（どのドメインでも試す）

/** いちばん外側の | で分ける */
function alternatives(source: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inClass = false;
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') {
      const end = source[i + 1] === 'Q' ? source.indexOf('\\E', i) : -1;
      i = end < 0 ? i + 1 : end + 1;
    } else if (inClass) inClass = c !== ']';
    else if (c === '[') inClass = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '|' && !depth) {
      parts.push(source.slice(start, i));
      start = i + 1;
    }
  }
  return [...parts, source.slice(start)];
}

const QUOTED = '\\\\Q[^\\\\]+\\\\E';
const PREFIX = '(?:\\((?:\\?:)?[^()]*\\)\\??|\\[[^\\]]*\\][*+]?\\??|\\\\w\\+\\\\\\.)*?';
const HOST = `(${QUOTED}|\\((?:\\?:)?${QUOTED}(?:\\|${QUOTED})*\\)|[a-z0-9]+(?:\\\\?-[a-z0-9]+)*(?:\\\\\\.[a-z0-9-]+)+)`;
const HEAD_RE = new RegExp(`^\\^?https?\\??://${PREFIX}${HOST}(?=\\\\?/|$|\\(\\?i\\)/|\\((?:\\?:)?/)`, 'i');

const quotedIn = (source: string) => [...source.matchAll(/\\Q([^\\]+\.[^\\]+)\\E/g)].map((m) => m[1]!.toLowerCase());

export function domainsOf(source: string): string[] | null {
  const domains = new Set<string>();
  for (const part of alternatives(source)) {
    const host = part.match(HEAD_RE)?.[1];
    if (!host) return null;
    const quoted = quotedIn(host);
    for (const d of quoted.length ? quoted : [host.replaceAll('\\', '').toLowerCase()]) domains.add(d);
  }
  return [...domains];
}

// ---- 文の中の URL の候補 ----
// 日本語の文が続いていても切れるよう、ASCII の URL の文字だけを読む（ブラウザの欄からコピーした URL は % の形になっている）。
// https:// がない時は、前が文字・点・スラッシュなどでない「ドメイン/…」だけ
const CANDIDATE_RE = /(?:https?:\/\/|(?<![\w./:@=%-])(?=(?:[a-z0-9-]+\.)+[a-z]{2,}\/))[^\s<>"'`{}|\\^\u0080-\uffff]+/gi;

function candidates(text: string): { url: string; at: number }[] {
  const found: { url: string; at: number }[] = [];
  for (const m of text.matchAll(CANDIDATE_RE)) {
    let at = m.index;
    // カンマなどで並べた次の URL を分ける（?url=https://… のように、中に入っているものは分けない）
    for (const part of m[0].split(/(?<=[,;)])(?=https?:\/\/)/i)) {
      let url = part.replace(/[.,;:!?]+$/, '');
      // 文を囲む括弧は外し、URL の中で対になっている括弧は残す
      while (/[)\]]$/.test(url) && !url.includes(url.endsWith(')') ? '(' : '[')) url = url.slice(0, -1).replace(/[.,;:!?]+$/, '');
      found.push({ url: /^https?:\/\//i.test(url) ? url : `https://${url}`, at });
      at += part.length;
    }
  }
  return found;
}

// ---- 一覧から作る ----
interface Pattern {
  site: string;
  source: string;
  re?: RegExp | null;
}

export function createSites(patterns: PluginPatterns): Sites {
  const byDomain = new Map<string, Pattern[]>();
  const anywhere: Pattern[] = [];
  const siteDomains = new Map<string, Set<string>>();
  const known = new Set<string>();
  let size = 0;
  for (const [site, sources] of Object.entries({ ...BUILTIN, ...patterns })) {
    if (!site.includes('.') && site !== DIRECT_SITE) continue;
    if (site !== DIRECT_SITE) size++;
    for (const source of sources) {
      if (!source) continue;
      const pattern: Pattern = { site, source };
      const domains = domainsOf(source);
      // 絞り込みに使えない形でも、書いてあるドメインは覚えておく（ボタンを出す許可と、別のドメインの見分けに使う）
      const own = siteDomains.get(site) ?? new Set();
      siteDomains.set(site, own);
      for (const d of domains ?? quotedIn(source)) {
        own.add(d);
        known.add(d);
      }
      if (!domains) {
        anywhere.push(pattern);
        continue;
      }
      for (const d of domains) {
        const list = byDomain.get(d);
        if (list) list.push(pattern);
        else byDomain.set(d, [pattern]);
      }
    }
  }

  function lookUp(u: URL): SiteMatch | null {
    const labels = u.hostname.split('.');
    const near = labels.flatMap((_, i) => byDomain.get(labels.slice(i).join('.')) ?? []);
    let best: SiteMatch | null = null;
    for (const p of new Set([...near, ...anywhere])) {
      const direct = p.site === DIRECT_SITE;
      if (best && direct) continue;
      if (p.re === undefined) p.re = toRegExp(p.source); // 使う分だけ、初めて使う時に作る
      const id = p.re?.exec(u.href)?.[0];
      // 専用のプラグインを先に、その中では長く読み取れたものを選ぶ
      if (id && (!best || best.direct || id.length > best.id.length)) best = { site: p.site, url: u.href, id, direct };
    }
    return best;
  }

  function match(url: string | null | undefined): SiteMatch | null {
    if (!url || !URL.canParse(url)) return null;
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const alias = known.has(u.hostname.replace(/^www\./, '')) ? undefined : ALIASES.find(([re]) => re.test(u.hostname));
    if (alias) u.hostname = alias[1];
    return lookUp(u);
  }

  return {
    size,
    match,
    find: (text) =>
      candidates(text).flatMap(({ url, at }) => {
        const m = match(url);
        return m && m.site !== GOFILE_SITE ? [{ ...m, at }] : [];
      }),
    domains: (site) => [...(siteDomains.get(site) ?? [])],
    siteOfDomain: (domain) => [...siteDomains].find(([, own]) => own.has(domain))?.[0] ?? null,
  };
}

// ---- 見分けたあとに使うもの ----

/** 同じ中身かを見るためのキー。ドメインだけが違う URL は同じになる */
export const contentKey = ({ site, id }: Pick<SiteMatch, 'site' | 'id'>): string =>
  `${site}:${id.replace(/^https?:\/\/[^/]*/i, '')}`;

/** URL の中の言葉（ドメインは入れない） */
export const urlWords = (url: string): string[] => url.replace(/^https?:\/\/[^/]*/i, '').match(/[\w-]+/g) ?? [];
/** ID らしい言葉か（6 文字以上で、数字か大文字を含む） */
export const isIdWord = (word: string): boolean => word.length >= 6 && /[0-9A-Z]/.test(word);

/**
 * JD2 の一覧の URL が、送った URL を短く書き直したものか（MediaFire の …/file/<ID>/<名前>/file → …/file/<ID>/file など）。
 * 一覧の URL の中の言葉が全部、送った URL にもあれば同じとみなす。ID らしい言葉が要る。
 * 同じサイトの URL どうしで使う
 */
export function isShortened(sent: string, listed: string): boolean {
  const known = new Set(urlWords(sent));
  const all = urlWords(listed);
  return all.some(isIdWord) && all.every((w) => known.has(w));
}

/** ページのタイトルから名前を取り出す。「<名前> | Bunkr」のように、サイトの名前が前か後ろに付いていれば外す。分からなければ null */
export function nameFromPageTitle(title: string | null | undefined, site: string): string | null {
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const label = plain(site.split('.')[0]!);
  // 短い名前（x.com など）は、ほかの言葉に混ざるので、ぴったり同じ時だけ
  const isSite = (s: string) => plain(s) === label || (label.length >= 4 && plain(s).includes(label));
  let name = (title || '').trim();
  const tail = name.match(/^(.*\S)?\s*[|·•–—»~:-]\s*([^|·•–—»~:]+)$/);
  if (tail && isSite(tail[2]!)) name = tail[1] ?? '';
  const head = name.match(/^([^|·•–—»~:]+?)\s*[|·•–—»~:-]\s+(.*)$/);
  if (head && isSite(head[1]!)) name = head[2]!;
  return name && !(name.length <= site.length && isSite(name)) ? name : null;
}

// ---- ボタンを出す許可（optional_host_permissions のうち、頼む分だけ）----
export const ALL_SITES = ['https://*/*', 'http://*/*'];
/** そのサイトのドメインの分。url: 今開いているページ（一覧にないドメインや http のページでも、そのページには出せるように） */
export function siteOrigins(domains: string[], url?: string): string[] {
  const origins = domains.map((d) => `https://*.${d}/*`);
  if (url) origins.push(`${new URL(url).origin}/*`);
  return [...new Set(origins)];
}
