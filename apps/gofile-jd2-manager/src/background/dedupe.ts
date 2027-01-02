// 重複タブの整理。同じコンテンツ（contentId）のタブが 2 つ以上あれば、1 つを残して閉じる。
// 残すタブの決まり（最初に開いたタブ・ピン留め優先）は、2つの拡張機能で共通（packages/jd2-common/src/tabs.ts）
import { groupTabs, splitDuplicates } from '../../../../packages/jd2-common/src/tabs.ts';
import { browser } from 'wxt/browser';
import { contentIdFromUrl } from '@/utils/gofile';
import { tabUrl, type Tab } from './core';
import { closeBatch, inBatches } from './close';

// Gofile タブを contentId ごとにまとめる。onlyIds を渡すとその contentId だけ。
export function groupByContent(tabs: Tab[], onlyIds: Set<string> | null = null): Map<string, Tab[]> {
  return groupTabs(tabs, (t) => {
    const id = contentIdFromUrl(tabUrl(t));
    return id && (!onlyIds || onlyIds.has(id)) ? id : null;
  });
}

export async function dedupe(onlyIds: Set<string> | null = null): Promise<number> {
  const split = (tabs: Tab[]) => [...groupByContent(tabs, onlyIds).values()].map(splitDuplicates);
  const all = split(await browser.tabs.query({})).flatMap((g) => g.dups);
  return inBatches(all, (batch) =>
    closeBatch(batch, 'duplicate', async (now, still) => {
      const targets: Tab[] = [];
      // 残すタブも、今の一覧で決め直す（残すはずのタブを利用者が閉じていたら、重複のうちの 1 つを残す）
      for (const { keep, dups } of split(now)) {
        const closing = dups.filter(still);
        const activeDup = closing.find((t) => t.active);
        if (activeDup) await switchToKept(keep, activeDup);
        targets.push(...closing);
      }
      return targets;
    }),
  );
}

// 選ばれていた重複タブを閉じる前に、残すタブへ切り替える。
// tab.active は「そのウィンドウで選ばれている」だけなので、別のウィンドウへ移るのは
// いま見ているウィンドウ（最後にフォーカスしたウィンドウ）のタブだった時だけにする。
async function switchToKept(keep: Tab, activeDup: Tab): Promise<void> {
  if (keep.windowId === activeDup.windowId) {
    await browser.tabs.update(keep.id!, { active: true }).catch(() => {});
    return;
  }
  const focused = await browser.windows.getLastFocused().catch(() => null);
  if (focused?.id !== activeDup.windowId) return; // 後ろのウィンドウ：閉じるだけ（Chrome が隣のタブを選ぶ）
  await browser.tabs.update(keep.id!, { active: true }).catch(() => {});
  await browser.windows.update(keep.windowId, { focused: true }).catch(() => {});
}
