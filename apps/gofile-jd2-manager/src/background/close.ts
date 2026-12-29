// タブを閉じて履歴に残す。不存在の報告を受けて閉じるのと、JD2 へ送れたタブを閉じるのもここ。
import { browser } from 'wxt/browser';
import { contentIdFromUrl } from '@/utils/gofile';
import type { CloseReason, LogEntry } from '@/utils/settings';
import { getSettings, tabUrl, within, type Tab, type TabId } from './core';
import { addLog, removeFromLog } from './log';

// 手動整理の間にこの拡張機能が閉じたタブと、その理由。
// 整理中のタブを自動処理（content script からの不存在報告や自動の重複整理）が先に閉じた時に、
// checkTab が「確認できなかった」ではなく本当の理由で数えるために使う。
const closedDuringScan = new Map<TabId, CloseReason>();
let tracking = false;

// 手動整理の始めと終わりに呼ぶ（どちらも、それまでの記録を消す）
export function trackClosures(on: boolean): void {
  tracking = on;
  closedDuringScan.clear();
}
export const closedReason = (tabId: TabId): CloseReason | undefined => closedDuringScan.get(tabId);

// 履歴の 1 件。時刻はどれも別にする（同じ URL のタブを同時に閉じても、時刻と URL で 1 件ずつ見分けられるように）
let lastAt = 0;
function logEntry(tab: Tab, reason: CloseReason): LogEntry {
  const url = tabUrl(tab);
  lastAt = Math.max(Date.now(), lastAt + 1);
  return { url, contentId: contentIdFromUrl(url), title: tab.title || '', reason, at: lastAt };
}

// タブを閉じて、続けて after（履歴に残すなど）を行う。既に閉じられていた等なら false
async function removeTab(tabId: TabId, reason: CloseReason, after?: () => Promise<void>): Promise<boolean> {
  // remove の完了を待つ間に checkTab がタブの消失に気づくことがあるので、先に記録する
  const mark = tracking && !closedDuringScan.has(tabId);
  if (mark) closedDuringScan.set(tabId, reason);
  try {
    await browser.tabs.remove(tabId);
    await after?.();
    return true;
  } catch {
    if (mark) closedDuringScan.delete(tabId);
    return false;
  }
}

export const closeTab = (tab: Tab, reason: CloseReason): Promise<boolean> =>
  removeTab(tab.id!, reason, () => addLog(logEntry(tab, reason)));

// ---- まとめて閉じる（重複・済み・手動整理の不存在）----
// 一度に閉じる数。多いほど履歴を書く回数は減るが、確かめてから閉じるまでの間が延びるので、区切って閉じる
export const CLOSE_BATCH = 50;
// 閉じ終わるのを待つ上限。「このサイトを離れますか？」が出たタブは、利用者が答えるまで（断ると、いつまでも）閉じ終わらない
const CLOSE_TIMEOUT = 10_000;
export async function inBatches(tabs: Tab[], fn: (batch: Tab[]) => Promise<number>): Promise<number> {
  let closed = 0;
  for (let i = 0; i < tabs.length; i += CLOSE_BATCH) closed += await fn(tabs.slice(i, i + CLOSE_BATCH));
  return closed;
}

// batch を閉じて、閉じた数を返す。
// - 履歴は、閉じる前に 1 回で書く。途中で service worker が止まっても、閉じたタブは必ず履歴にある。
//   書けなければ閉じない。閉じなかった分は、あとで履歴から外す（まだ閉じるかもしれない分は残す）
// - 書いている間に、利用者がタブを切り替えた・移動した・ピン留めした・閉じたかもしれないので、
//   閉じる直前に、今のタブの一覧から閉じるものを choose で決め直す。選べるのは still が true のタブだけ
//   （batch の中にあり、履歴に書いたのと同じコンテンツのままで、ピン留めされていない）
export async function closeBatch(
  batch: Tab[],
  reason: CloseReason,
  choose: (now: Tab[], still: (t: Tab) => boolean) => Tab[] | Promise<Tab[]>,
): Promise<number> {
  if (!batch.length) return 0;
  const left = new Map(batch.map((t) => [t.id!, logEntry(t, reason)]));
  await addLog(...left.values());
  const still = (t: Tab) => {
    const entry = left.get(t.id!);
    return !!entry && !t.pinned && contentIdFromUrl(tabUrl(t)) === entry.contentId;
  };
  let closed = 0;
  try {
    const targets = await choose(await browser.tabs.query({}), still);
    await Promise.all(
      targets.map(async (t) => {
        const gone = await within(CLOSE_TIMEOUT, removeTab(t.id!, reason));
        if (gone) closed++;
        if (gone !== false) left.delete(t.id!);
        if (gone === undefined) closedDuringScan.delete(t.id!); // まだ開いているので、閉じたと数えない
      }),
    );
  } finally {
    if (left.size) await removeFromLog(...left.values());
  }
  return closed;
}

// ---- 不存在タブ（content script からの報告）----
export async function handleNotFound(tabId: TabId, contentId: unknown): Promise<void> {
  const { autoNotFound } = await getSettings();
  if (!autoNotFound) return;
  const tab = await browser.tabs.get(tabId).catch(() => null);
  // 報告後に別ページへ移動していたら閉じない
  if (!tab || tab.pinned || contentIdFromUrl(tab.url) !== contentId) return;
  await closeTab(tab, 'notFound');
}

// ---- JD2 へ送れたタブ（「送れたらタブを閉じる」。send.ts から）----
export async function closeSent(tabId: TabId, contentId: string | null): Promise<void> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  // JD2 の応答を待つ間（最長 60 秒）に、別のページへ移動したり（移動の途中も）ピン留めしたりしたタブは閉じない
  if (!tab || !contentId || tab.pinned || contentIdFromUrl(tabUrl(tab)) !== contentId) return;
  await closeTab(tab, 'sent');
}
