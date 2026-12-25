// Windows などの通知。ページを開いていない間に起きたこと（JD2 で落とし終えた・失敗した・見届けをあきらめた・見届けられない・未送信を送り直した・新しい版への切り替えを待っている）を知らせる。
// 設定「JD2 の結果を通知する」がオフなら出さない。
import { browser } from 'wxt/browser';
import { getSettings } from './core';

// 種類ごとに 1 つだけ出す（同じ種類の新しい知らせは、前の知らせと入れ替わる）
export type NotifyKind = 'done' | 'failed' | 'dropped' | 'unwatched' | 'resend' | 'update' | 'inbox';

export async function notify(kind: NotifyKind, title: string, message: string): Promise<void> {
  if (!(await getSettings()).notifyJd) return;
  // 通知が出せなくても、処理は続ける
  await browser.notifications
    .create(kind, { type: 'basic', iconUrl: browser.runtime.getURL('/icons/icon128.png'), title, message })
    .catch((e: unknown) => console.warn(e));
}

// 名前の並び（多い時は先頭だけ）
const NAMES_SHOWN = 3;
export const nameList = (names: string[]): string =>
  names
    .slice(0, NAMES_SHOWN)
    .map((n) => `「${n}」`)
    .join('') + (names.length > NAMES_SHOWN ? ` ほか ${names.length - NAMES_SHOWN} 件` : '');
