// 閉じたタブの履歴（storage.local の log）と、済みの記録（done）の読み書き。
// 書き込みはどれも withLog の列に並べる（書き込みの途中に別の書き込みが割り込んで、内容を書き戻さないように）
import { browser } from 'wxt/browser';
import { withinRetention, type DoneRecord, type LogEntry } from '@/utils/settings';
import type { DroppedRecord, PendingRecord } from '@/utils/jd2';
import { getSettings, withLog } from './core';

// 一括整理で数百タブを閉じても取り消せるよう多めに残す（古いものは保存期間で消える）
const LOG_MAX = 500;

// 期限切れ履歴の削除：1時間ごと、ブラウザ起動時、保存期間を変えた時
export const PRUNE_ALARM = 'pruneLog';

export const getLog = async (): Promise<LogEntry[]> =>
  ((await browser.storage.local.get('log')) as { log?: LogEntry[] }).log ?? [];
export const getDone = async (): Promise<DoneRecord> =>
  ((await browser.storage.local.get('done')) as { done?: DoneRecord }).done ?? {};
// JD2 で落とし終えるのを待っているコンテンツ（書くのは done.ts）
export const getPending = async (): Promise<PendingRecord> =>
  ((await browser.storage.local.get('jdPending')) as { jdPending?: PendingRecord }).jdPending ?? {};
// 落とし終えたのを確かめられず、待ちから外したコンテンツ（書くのは done.ts）
export const getDropped = async (): Promise<DroppedRecord> =>
  ((await browser.storage.local.get('jdDropped')) as { jdDropped?: DroppedRecord }).jdDropped ?? {};
// JD2 につながらず、見届けずに済みにしたコンテンツの数（書くのは done.ts。つながったら消える）
export const getUnwatched = async (): Promise<number> =>
  ((await browser.storage.local.get('unwatched')) as { unwatched?: number }).unwatched ?? 0;

// 履歴に足す（entries は閉じた順）。書くたびに、履歴の全部（最大 LOG_MAX 件）が開いている Gofile のタブ全部にも届く
// （ブリッジが storage の変化を見ているため）ので、まとめて閉じる時は、まとめて渡して 1 回で書く
export const addLog = (...entries: LogEntry[]) =>
  withLog(async () => {
    const [log, { retentionDays }] = await Promise.all([getLog(), getSettings()]);
    for (const entry of entries) log.unshift(entry);
    await browser.storage.local.set({ log: withinRetention(log, retentionDays).slice(0, LOG_MAX) });
  });

export const pruneLog = () =>
  withLog(async () => {
    const [log, { retentionDays }] = await Promise.all([getLog(), getSettings()]);
    const kept = withinRetention(log, retentionDays);
    if (kept.length !== log.length) await browser.storage.local.set({ log: kept });
  });

export const removeFromLog = (...entries: Pick<LogEntry, 'at' | 'url'>[]) =>
  withLog(async () => {
    const log = await getLog();
    await browser.storage.local.set({ log: log.filter((e) => !entries.some((x) => x.at === e.at && x.url === e.url)) });
  });

// 履歴か済みの記録を全部消す（ポップアップ・設定の画面のボタン）。済みを消す時は、JD2 待ちも消す
// （ポップアップが storage を直接書くと、書き込み中の処理が消す前の内容を書き戻してしまうので、ここを通す）
export const clearRecords = (kind: 'log' | 'done') =>
  withLog(() =>
    kind === 'log'
      ? browser.storage.local.set({ log: [] })
      : browser.storage.local.remove(['done', 'jdPending', 'jdDropped', 'unwatched']),
  );
