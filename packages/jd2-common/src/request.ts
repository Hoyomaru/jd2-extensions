import { sleep as realSleep } from './async.ts';

export interface RequestOptions {
  fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  attempts?: number;
  timeoutMs?: number;
}

/**
 * 呼び直しを少なくした呼び方（画面の状態確認・開始前の確認用）。
 * JD2 が起動していないときに、ふつうの呼び方だと約9秒待ってからでないと分からないため。
 * JD2 は接続の2〜3割をいきなり切るので、5回（待ちは合計約3秒）までは呼び直す（続けて5回切られるのは 0.3% ほど）
 */
export const QUICK: RequestOptions = { attempts: 5, timeoutMs: 3_000 };

/** JD2 のローカルAPIの URL を作る。引数は JSON にして URL エンコードし、順番どおり `?a&b` の形で渡す */
export function jdApiUrl(base: string, path: string, params: unknown[]): string {
  const query = params.map((p) => encodeURIComponent(JSON.stringify(p))).join('&');
  return `${base}/${path}${query ? `?${query}` : ''}`;
}

/**
 * JD2 のローカルAPIを1回呼ぶ。
 * JD2 の Deprecated Api は、負荷に関係なく接続の2〜3割をいきなり切り、ときどき応答の途中で止まる。
 * 切られる・止まるは本文を読み終えるまでのどこでも起きるので、そこまでを1回として、少し待って呼び直す。
 * JD2 が返した応答は（エラーでも）そのまま返す。JSON でなければ json は null。
 * ずっとつながらなければ null を返す（どんなエラーにするかは呼ぶ側が決める）
 */
export async function fetchJd(
  url: string,
  { fetchFn = globalThis.fetch, sleep = realSleep, attempts = 8, timeoutMs = 8_000 }: RequestOptions = {},
): Promise<{ ok: boolean; status: number; json: any } | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    // 切られるのは一瞬なので、最初は短く待つ（0.2, 0.4, 0.8, 1.6, 2, 2, 2 秒）
    if (attempt > 0) await sleep(Math.min(200 * 2 ** (attempt - 1), 2_000));
    let text: string;
    let res: Response;
    try {
      res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
      text = await res.text();
    } catch {
      continue;
    }
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // JSON でない応答は JD2 側のエラーとして呼び出し元に任せる
    }
    return { ok: res.ok, status: res.status, json };
  }
  return null;
}
