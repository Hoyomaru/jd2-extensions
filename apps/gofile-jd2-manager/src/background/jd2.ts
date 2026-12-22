// JDownloader 2 のローカル API（JD2 の詳細設定の「Deprecated Api」、既定 http://127.0.0.1:3128）を呼ぶ。
// 応答は { data: ... }。
// JD2 は Origin ヘッダーの付いたリクエストを断るので、呼ぶ前に Origin を外す規則を入れる（origin-rule.ts）。
// 呼び直し・URL の組み立ては packages/jd2-common にある（linkex-jd2-manager と共通）。
import { LINK_FIELDS } from '../../../../packages/jd2-common/src/links.ts';
import { fetchJd, jdApiUrl, QUICK, type RequestOptions } from '../../../../packages/jd2-common/src/request.ts';
import type { JdLink } from '@/utils/jd2';
import { installOriginRule } from './origin-rule';

// JD2 にずっとつながらない（起動していない・Deprecated Api がオフ・呼び直しても切られる）
export class JdUnreachable extends Error {}

async function jd<T>(base: string, options: RequestOptions, path: string, ...params: unknown[]): Promise<T> {
  await installOriginRule();
  const res = await fetchJd(jdApiUrl(base, path, params), options);
  if (!res) throw new JdUnreachable('JD2 につながりません');
  if (!res.ok || !res.json) throw new Error(`JD2 のエラー：${res.json?.type ?? `HTTP ${res.status}`}`);
  return res.json.data as T;
}

// JD2 につながるか手早く確かめ、JD2 の版を返す。つながらなければ例外
export const pingJd = (base: string) => jd<number>(base, QUICK, 'jd/version');

// ダウンロード一覧とリンクグラバーを全部取る（JD2 は絞り込めないので、毎回全件）
export async function queryAll(base: string): Promise<{ downloads: JdLink[]; grabbed: JdLink[] }> {
  const downloads = await jd<JdLink[]>(base, {}, 'downloadsV2/queryLinks', { url: true, addedDate: true, ...LINK_FIELDS });
  const grabbed = await jd<JdLink[]>(base, {}, 'linkgrabberv2/queryLinks', { url: true, maxResults: -1, startAt: 0 });
  return { downloads, grabbed };
}
