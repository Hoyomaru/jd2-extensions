import { apiList } from '../shared/api-list';
import { sleep } from '../shared/async';
import { judgeLogin } from '../shared/auth';
import { describeError, errorText, linkexFailureText } from '../shared/error-text';
import { bindLinkexApi } from '../shared/linkex-endpoints';
import {
  ACCOUNT_CHANGED,
  isTrafficRefusal,
  isTransientLinkexFailure,
  linkexRetryDelay,
  parseRetryAfter,
} from '../shared/linkex-transient';
import { callLinkex, LinkexLoginError } from './linkex-tab';

/** 容量不足のエラーコード（Web版のコードより） */
export const DISK_SPACE_FULL = 413300;

export class LinkexError extends Error {
  constructor(
    message: string,
    readonly code: number | null = null,
    readonly detail: unknown = null,
  ) {
    super(message);
  }
}

/**
 * Linkex が一時的に応えない（通信が切れた・速度制限・サーバーの不調）。
 * 件ごとの失敗には数えず、しばらく待ってから続ける
 */
export class LinkexTransientError extends Error {}

/**
 * 転送量の上限に達していて、Linkex が URL の発行（file/get）を断った。
 * 件ごとの失敗には数えず、全体で転送量が戻るのを待つ
 */
export class LinkexTrafficLimitError extends Error {}

/**
 * 頼んだときのアカウントから切り替わっていたので、送らなかった（Linkex には何も起きていない）。
 * 件ごとの失敗には数えず、新しいアカウントで取り直す
 */
export class LinkexAccountChangedError extends Error {}

/**
 * 今のアカウントが分からないので、保存・コピー探し・削除をしなかった（Linkex には何も起きていない）。
 * しばらく待ってから確かめ直す
 */
export class LinkexAccountUnknownError extends Error {}

/**
 * 自分のファイルの一覧（ルート）が取れなかった。どの件でも同じ一覧を使うので、件のせいではない。
 * 件ごとの失敗には数えず、続くようなら全体を止める
 */
export class LinkexListingError extends Error {}

/** 最後に Linkex から応答を受け取れた時刻（つながらない時間を数えるため） */
let okAt = Date.now();
export const linkexOkAt = () => okAt;

async function call<T>(method: 'get' | 'post', path: string, payload?: unknown, expectUid?: string): Promise<T> {
  const req = {
    method,
    path,
    ...(expectUid ? { expectUid } : {}),
    ...(method === 'get' ? { params: payload } : { data: payload }),
  };
  let res = await callLinkex(req);
  // 一時的な失敗は少し待って呼び直す（429 は枠が空くまで長めに。待ちは shared/linkex-transient.ts）
  for (let attempt = 0; !res.ok; attempt++) {
    const delay = linkexRetryDelay(method, { ...res, retryAfterMs: parseRetryAfter(res.retryAfter, Date.now()) }, attempt);
    if (delay === null) break;
    await sleep(delay);
    res = await callLinkex(req);
  }
  if (!res.ok && res.error === ACCOUNT_CHANGED)
    throw new LinkexAccountChangedError(`Linkexのアカウントが切り替わっています: ${path}`);
  // 中身付きのエラーでも、Linkex から応答は来ている
  if (res.ok || !isTransientLinkexFailure(res)) okAt = Date.now();
  if (!res.ok) {
    // 401、またはログイン情報が消えている状態での失敗は、ログイン切れとして全体を止める
    // （ログイン情報が読めない形のときは決めつけず、件ごとの失敗として扱う）
    if (res.status === 401 || judgeLogin(res.authEntries ?? []) === false) {
      throw new LinkexLoginError(`${path}: ${res.error}`);
    }
    if (isTransientLinkexFailure(res)) {
      throw new LinkexTransientError(
        `Linkexが一時的に応答しません: ${path}: ${res.error}${res.status ? `（HTTP ${res.status}）` : ''}`,
      );
    }
    if (isTrafficRefusal(path, res)) {
      throw new LinkexTrafficLimitError(`転送量の上限に達したため、LinkexがURLを出しません: ${path}: ${res.error}`);
    }
    const detail = res.detail as any;
    const code = Number(detail?.code ?? NaN);
    const text = linkexFailureText({ error: res.error, status: res.status, code: detail?.code ?? res.code });
    throw new LinkexError(`${path}: ${text}`, Number.isFinite(code) ? code : null, detail);
  }
  const env = res.data as { code?: number; message?: string; data?: T } | null;
  if (env && typeof env === 'object' && 'code' in env && env.code !== 0) {
    throw new LinkexError(`${path}: ${linkexFailureText({ error: env.message, code: env.code })}`, env.code ?? null, env);
  }
  return (env?.data ?? (env as unknown)) as T;
}

/** Linkex API（呼び先の一覧は shared/linkex-endpoints.ts。裏の埋め込みページ（使えなければ固定タブ）の中で呼び、一時的な失敗は呼び直す） */
export const api = bindLinkexApi(call);

/** ページ送りしながら一覧を全部取る */
export async function collectPages(fetchPage: (page: number) => Promise<any>, maxPages = 200): Promise<any[]> {
  const all: any[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const data = await fetchPage(page);
    let list: any[];
    try {
      list = apiList(data);
    } catch (e) {
      throw new LinkexError(describeError(errorText(e)));
    }
    all.push(...list);
    const pg = data?.pagination;
    const hasNext = pg ? Boolean(pg.hasNext ?? (pg.totalPages && page < pg.totalPages)) : list.length >= 100;
    if (!hasNext || list.length === 0) break;
  }
  return all;
}
