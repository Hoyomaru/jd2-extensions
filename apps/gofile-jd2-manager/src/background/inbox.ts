// リンクの受け口（tools/link-inbox）に届いた Gofile のリンクを、ページを開かずに JD2 へ送る。
// 取りに行く決まりは linkex-jd2-manager と共通の packages/jd2-common/src/inbox.ts。
// アラームは、設定で接続先を入れている間だけ置く。
import { browser } from 'wxt/browser';
import { createInboxCheck } from '../../../../packages/jd2-common/src/inbox.ts';
import { sendListText } from '@/utils/cnl';
import { getSettings } from './core';
import { notify } from './notify';
import { sendList } from './send';

export const INBOX_ALARM = 'inbox';

export const checkInbox = createInboxCheck({
  app: 'gofile',
  base: async () => (await getSettings()).inboxUrl,
  add: async (url) => {
    // 確かめる画面を出せないので、右クリックと同じく、前に送ったものは飛ばす
    const r = await sendList(url, { bareIds: 'none', prior: 'skip' });
    // JD2 につながらない時は未送信に入り、あとで送り直されるので、受け取れたことにする
    return { ok: 'sent' in r && r.sent + r.skipped > 0, note: sendListText(r) };
  },
  finish: (results) => notify('inbox', `受け口に届いたリンク ${results.length} 件`, results.map((r) => r.note).join('\n')),
});

// 設定に合わせてアラームを置く・外す。soon: すぐ 1 回取りに行く
export async function scheduleInbox(soon = false): Promise<void> {
  if (!(await getSettings()).inboxUrl) {
    await browser.alarms.clear(INBOX_ALARM);
    return;
  }
  if (!(await browser.alarms.get(INBOX_ALARM))) await browser.alarms.create(INBOX_ALARM, { periodInMinutes: 1 });
  if (soon) await checkInbox();
}
