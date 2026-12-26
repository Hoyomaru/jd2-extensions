/**
 * リンクの受け口（tools/link-inbox）から、自分の分のリンクを取ってくる決まり。
 *
 * 受け口はこの PC で動く小さなプログラムで、iPhone などから送ったリンクをためておく。拡張機能は1分ごとに取りに行き、
 * 足せたかを1件ずつ返す。返すまで受け口に残るので、途中でブラウザが閉じても失わない
 */
import { LOCAL_HOSTS } from './origin-rule.ts';

export const INBOX_EXAMPLE = 'http://127.0.0.1:8750';
const TIMEOUT_MS = 5_000;

export interface InboxOutcome {
  ok: boolean;
  /** 送った人に見せる文（受け口の画面と通知に出す） */
  note: string;
  /** 何度試しても変わらない（対応していないリンクなど）ので、受け口にもう待たせない */
  giveUp?: boolean;
}

export interface InboxDeps {
  app: 'linkex' | 'gofile';
  /** 受け口の接続先（設定）。空なら受け取らない */
  base: () => Promise<string>;
  /** リンクを1つ足す。例外は「足せなかった」として扱う */
  add: (url: string) => Promise<InboxOutcome>;
  /** 終わった分（足せた・もう試さない）を知らせる。何も無ければ呼ばない */
  finish: (results: InboxOutcome[]) => Promise<void>;
  fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
}

/** 受け口を呼ぶ。動いていない・断られた・読めない応答なら null */
async function call(fetchFn: InboxDeps['fetchFn'], url: string, body?: unknown): Promise<Record<string, unknown> | null> {
  try {
    const res = await (fetchFn ?? globalThis.fetch)(url, {
      method: body === undefined ? 'GET' : 'POST',
      // このヘッダーが無い頼みは、よそのサイトからのものとして断られる
      headers: { 'X-Link-Inbox': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json: unknown = res.ok ? await res.json() : null;
    return json !== null && typeof json === 'object' ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 受け口が動いているか（設定の画面の「つながるか確かめる」） */
export const pingInbox = async (base: string, fetchFn?: InboxDeps['fetchFn']): Promise<boolean> =>
  (await call(fetchFn, `${base}/ping`))?.ok === true;

/**
 * 取りに行く関数を作る。ときどき呼ぶと、届いているリンクを順に足す。
 * 前の分がまだ終わっていなければ、何もしない（大きな共有は読むのに数分かかる）
 */
export function createInboxCheck(deps: InboxDeps): () => Promise<void> {
  let checking = false;
  /** 足せたのに、受け口に返せなかった分。次は足さずに、返すだけにする */
  const unreported = new Map<string, InboxOutcome>();

  async function check(): Promise<void> {
    const base = await deps.base();
    if (!base) return;
    const items = (await call(deps.fetchFn, `${base}/items?app=${deps.app}`))?.items;
    const finished: InboxOutcome[] = [];
    try {
      for (const item of Array.isArray(items) ? items : []) {
        if (typeof item?.id !== 'string' || typeof item.url !== 'string') continue;
        const earlier = unreported.get(item.id);
        const outcome =
          earlier ?? (await deps.add(item.url).catch((e: unknown) => ({ ok: false, note: String((e as Error)?.message || e) })));
        if (outcome.ok && !earlier) {
          finished.push(outcome);
          unreported.set(item.id, outcome);
        }
        const answer = await call(deps.fetchFn, `${base}/done`, { id: item.id, ...outcome });
        if (!answer) continue;
        unreported.delete(item.id);
        // 足せなかった分は、受け口がもう試さないと決めたときだけ知らせる
        if (!outcome.ok && answer.final === true) finished.push(outcome);
      }
    } finally {
      if (finished.length) await deps.finish(finished);
    }
  }

  return async () => {
    if (checking) return;
    checking = true;
    try {
      await check();
    } finally {
      checking = false;
    }
  };
}

/** 設定の接続先を確かめ、使える形にそろえる。空なら受け取らない。この PC の中だけにできる */
export function checkInboxUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  let text = input.trim();
  if (!text) return { ok: true, url: '' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  const url = URL.canParse(text) ? new URL(text) : null;
  if (
    url?.protocol !== 'http:' ||
    !LOCAL_HOSTS.includes(url.hostname) ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    return { ok: false, error: `受け口の接続先は、このPCの中の ${INBOX_EXAMPLE} のような形で書いてください` };
  }
  return { ok: true, url: `http://${url.host}` };
}
