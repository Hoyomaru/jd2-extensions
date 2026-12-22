/** JD2 のローカルAPIを呼べる、このパソコンの中の名前（manifest の host_permissions と同じ） */
export const LOCAL_HOSTS = ['127.0.0.1', 'localhost'];

const RULE_ID = 1;

/**
 * JD2のローカルAPIは、Origin ヘッダーの付いたリクエストを「Bad Origin」として断る
 * （ほかのWebページから勝手に操作されないための仕組み）。
 * 拡張機能の fetch には Origin が付いてしまうので、この拡張機能自身が hosts に送るときだけ外す。
 * declarativeNetRequest.updateSessionRules に渡す中身を返す（同じ ID を消してから足すので、入れ直しても重ならない）
 */
export function originRuleUpdate(extensionId: string, hosts: string[] = LOCAL_HOSTS) {
  return {
    removeRuleIds: [RULE_ID],
    addRules: [
      {
        id: RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders' as const,
          requestHeaders: [{ header: 'origin', operation: 'remove' as const }],
        },
        condition: {
          requestDomains: hosts,
          initiatorDomains: [extensionId],
          resourceTypes: ['xmlhttprequest' as const, 'other' as const],
        },
      },
    ],
  };
}
