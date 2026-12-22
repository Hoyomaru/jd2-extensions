// 重複タブの整理。同じコンテンツ（contentId）のタブが 2 つ以上あれば、1 つを残して閉じる。
// 残すタブの決まり（最初に開いたタブ・ピン留め優先）は、2つの拡張機能で共通（packages/jd2-common/src/tabs.ts）
import { groupTabs, splitDuplicates } from '../../../../packages/jd2-common/src/tabs.ts';
import { browser } from 'wxt/browser';
import { contentIdFromUrl } from '@/utils/gofile';
import { tabUrl, type Tab } from './core';
import { closeTab } from './close';

// Gofile タブを contentId ごとにまとめる。onlyIds を渡すとその contentId だけ。
export function groupByContent(tabs: Tab[], onlyIds: Set<string> | null = null): Map<string, Tab[]> {
  return groupTabs(tabs, (t) => {
    const id = contentIdFromUrl(tabUrl(t));
    return id && (!onlyIds || onlyIds.has(id)) ? id : null;
  });
}

export async function dedupe(onlyIds: Set<string> | null = null): Promise<number> {
  const groups = groupByContent(await browser.tabs.query({}), onlyIds);
  let closed = 0;
  for (const list of groups.values()) {
    const { keep, dups } = splitDuplicates(list);
    if (!dups.length) continue;
    const activeDup = dups.find((t) => t.active);
    if (activeDup) await switchToKept(keep, activeDup);
    for (const t of dups) if (await closeTab(t, 'duplicate')) closed++;
  }
  return closed;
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
