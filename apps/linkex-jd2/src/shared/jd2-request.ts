import { fetchJd, type RequestOptions } from '../../../../packages/jd2-common/src/request.ts';

export { jdApiUrl, QUICK, type RequestOptions } from '../../../../packages/jd2-common/src/request.ts';

/** JD2 にずっとつながらない（呼び直しても切られる・応答が止まる） */
export class Jd2ConnectionError extends Error {
  constructor(
    message = 'JD2に接続できません。JD2が起動しているか、詳細設定の「Deprecated Api」がオンか、接続先の設定を確認してください',
  ) {
    super(message);
  }
}

/**
 * JD2 には届いたが、JD2 がエラーを返した（type は JD2 の返した種類。AUTH_FAILED など。分からなければ undefined）。
 * 見分けは文言ではなく type で行う
 */
export class Jd2ApiError extends Error {
  readonly type: string | undefined;
  constructor(type: string | undefined, message: string) {
    super(message);
    this.type = type;
  }
}

/** JD2 にリクエストを断られた（Origin を外す決まりが効いていないなど）。件ごとの失敗ではなく、全体を止めて知らせる */
export function isJdAuthFailure(e: unknown): boolean {
  return e instanceof Jd2ApiError && e.type === 'AUTH_FAILED';
}

/** JD2 のローカルAPIを1回呼ぶ（切られたら呼び直す）。ずっとつながらなければ Jd2ConnectionError */
export async function requestJd(url: string, opts?: RequestOptions): Promise<{ ok: boolean; status: number; json: any }> {
  const res = await fetchJd(url, opts);
  if (!res) throw new Jd2ConnectionError();
  return res;
}
