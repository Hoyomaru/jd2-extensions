/**
 * リンクの受け口（tools/link-inbox）に届いた共有リンクを、キューに足す。1分ごとの見回りから呼ぶ。
 * 取りに行く決まりは gofile-jd2-manager と共通の packages/jd2-common/src/inbox.ts
 */
import { createInboxCheck } from '../../../../packages/jd2-common/src/inbox.ts';
import { addedText, startAfterAdd } from './add-links';
import { enqueueShares } from './enqueue';
import { notify } from './notify';
import { whileHandling } from './self-update';
import { loadSettings } from './settings-store';
import { logEvent } from './store';

/** 今回の見回りで、キューに足した件があるか */
let added = false;

const check = createInboxCheck({
  app: 'linkex',
  base: async () => (await loadSettings()).inboxUrl,
  add: async (url) => {
    const r = await enqueueShares(url);
    const failed = r.failed[0]?.error ?? (r.invalid.length ? 'Linkex の共有リンクとして読めません' : undefined);
    if (failed) return { ok: false, note: failed };
    if (r.added) added = true;
    return { ok: true, note: addedText(r) };
  },
  finish: async (results) => {
    const notes = results.map((r) => (r.ok ? r.note : `追加できませんでした: ${r.note}`));
    const started = added ? await startAfterAdd() : null;
    added = false;
    if (started) notes.push(started);
    for (const r of results) await logEvent(r.ok ? 'info' : 'warn', `受け口に届いたリンク: ${r.note}`);
    await notify('inbox', `受け口に届いたリンク ${results.length}件`, notes.join('\n'));
  },
});

/** 足している途中で、自分を読み込み直さないようにする */
export const checkInbox = () => whileHandling('queue.add', check());
