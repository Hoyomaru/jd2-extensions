import { originRuleUpdate } from '../../../../packages/jd2-common/src/origin-rule.ts';

/** この拡張機能から JD2（127.0.0.1 / localhost）へのリクエストだけ、Origin ヘッダーを外す */
export async function installOriginRule(): Promise<void> {
  await chrome.declarativeNetRequest.updateSessionRules(originRuleUpdate(chrome.runtime.id));
}
