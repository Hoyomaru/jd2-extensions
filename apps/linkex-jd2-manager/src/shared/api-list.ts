/** 一覧の応答が思っていない形だったときの印（shared/error-text.ts で文にする） */
export const BAD_LIST = 'bad_list';

/**
 * Linkex の一覧の応答から、並び（list）を取り出す。並びが読めなければ失敗にする。
 * 空の一覧とみなすと、見張りでは全部が新着に見え、コピー探しではほかのファイルを「自分が作ったコピー」と取り違える。
 * Linkex は空のフォルダで list を省き、件数（pagination.totalCount）に 0 を入れて返す（2026-12-31 に確かめた）。
 * 並びが無いときは、件数が 0 とはっきり分かるときだけ空とみなす。list: null は、件数があると分かるときのほかは空とみなす
 */
export function apiList(data: any): any[] {
  if (Array.isArray(data?.list)) return data.list;
  const count = data?.pagination?.totalCount ?? data?.pagination?.total;
  if (data?.list === undefined && count === 0) return [];
  if (data?.list === null && !(Number(count) > 0)) return [];
  throw new Error(BAD_LIST);
}
