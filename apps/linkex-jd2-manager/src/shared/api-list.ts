/** 一覧の応答が思っていない形だったときの印（shared/error-text.ts で文にする） */
export const BAD_LIST = 'bad_list';

/**
 * Linkex の一覧の応答から、並び（list）を取り出す。並びが読めなければ失敗にする。
 * 空の一覧とみなすと、見張りでは全部が新着に見え、コピー探しではほかのファイルを「自分が作ったコピー」と取り違える。
 * 空のフォルダを list: null で返すことに備え、件数があると分かるときのほかは、null は空とみなす
 */
export function apiList(data: any): any[] {
  if (Array.isArray(data?.list)) return data.list;
  if (data?.list === null && !(Number(data.pagination?.total) > 0)) return [];
  throw new Error(BAD_LIST);
}
