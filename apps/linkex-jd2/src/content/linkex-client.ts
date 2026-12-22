import { isLinkexUrl } from '../shared/linkex-origin';

/**
 * Linkex のページの中で、ページ自身の通信部品を取り出す。
 * ページの入り口のスクリプト（index-<hash>.js）を import() すると、ページが使っているのと同じモジュールの実体が返る。
 * その中から get / post / instance を持つ「通信用の部品」を形で探す（名前は更新のたびに変わるため）。
 */

/** ドライブの入り口のスクリプト */
export const DRIVE_SCRIPT = /\/drive\/assets\/js\/index-[^/]+\.js(\?.*)?$/;
/** 共有ページの入り口のスクリプト */
const LANDING_SCRIPT = /\/landing\/assets\/js\/index-[^/]+\.js(\?.*)?$/;

/** ページが読み込んだスクリプトのうち、patterns に合うもの（先に書いた形を優先）。Linkex の出どころのものだけを使う */
function findScript(patterns: RegExp[]): string | undefined {
  const sources = [
    ...Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')).map((s) => s.src),
    ...performance.getEntriesByType('resource').map((e) => e.name),
  ].filter(isLinkexUrl);
  for (const pattern of patterns) {
    const src = sources.find((s) => pattern.test(s));
    if (src) return src;
  }
  return undefined;
}

type Found = { ok: true; client: any } | { ok: false; error: 'index_not_found' | 'client_not_found' };

async function loadClient(patterns: RegExp[]): Promise<Found> {
  const src = findScript(patterns);
  if (!src) return { ok: false, error: 'index_not_found' };
  const mod: Record<string, unknown> = await import(/* @vite-ignore */ src);
  const client = Object.values(mod).find(
    (v: any) =>
      v &&
      typeof v === 'object' &&
      typeof v.get === 'function' &&
      typeof v.post === 'function' &&
      v.instance &&
      typeof v.instance.request === 'function',
  );
  return client ? { ok: true, client } : { ok: false, error: 'client_not_found' };
}

/** ドライブの通信部品（ログイン付きの API に使う）。見つけたら window に覚える */
export async function driveClient(): Promise<Found> {
  const w = window as unknown as { __linkexJd2Client?: any };
  if (w.__linkexJd2Client) return { ok: true, client: w.__linkexJd2Client };
  const found = await loadClient([DRIVE_SCRIPT]);
  if (found.ok) {
    w.__linkexJd2Client = found.client;
    // 応答がないときに「通信が返ってきたか」を調べられるよう、通信の記録を多めに残す（初期値は250件）
    performance.setResourceTimingBufferSize(5000);
  }
  return found;
}

/** 共有を読む通信部品。共有の中身はログインなしで読めるので、共有ページのものでもよい */
export async function walkClient(): Promise<Found> {
  const w = window as unknown as { __linkexJd2WalkClient?: any };
  if (w.__linkexJd2WalkClient) return { ok: true, client: w.__linkexJd2WalkClient };
  const found = await loadClient([DRIVE_SCRIPT, LANDING_SCRIPT]);
  if (found.ok) w.__linkexJd2WalkClient = found.client;
  return found;
}
