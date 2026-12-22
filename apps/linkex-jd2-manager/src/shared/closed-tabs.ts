/**
 * 共有ページのタブの整理の決まり。タブの見分け方と、「最近閉じたタブ」の記録の形
 * （閉じる・記録を書くのは background/share-tabs.ts、画面は dashboard/tabs-view.ts）
 */
import { groupTabs, splitDuplicates } from '../../../../packages/jd2-common/src/tabs.ts';
import { parseShareToken } from './share-url.ts';

/** 最近閉じたタブ（新しいものが先頭） */
export const CLOSED_TABS_KEY = 'closedTabs';
export const CLOSED_TABS_MAX = 500;
export const CLOSED_TABS_DAYS = 7;

/** duplicate: 同じ共有のタブがほかにあった / added: キューに追加し終えた */
export type ClosedReason = 'duplicate' | 'added';
export const CLOSED_REASONS: Record<ClosedReason, string> = { duplicate: '重複', added: '追加済み' };

export interface ClosedTab {
  url: string;
  token: string;
  title: string;
  reason: ClosedReason;
  at: number;
}

interface PageTab {
  id?: number;
  pinned: boolean;
  url?: string;
  pendingUrl?: string;
}

/** タブが開いている（読み込み中なら、これから開く）共有。共有ページでなければ null */
export function tabShareToken(tab: PageTab): string | null {
  const url = tab.pendingUrl || tab.url || '';
  return url.includes('://') ? parseShareToken(url) : null;
}

/** 開いている共有ページのタブを、共有ごとにまとめる */
export const groupShareTabs = <T extends PageTab>(tabs: readonly T[]): Map<string, T[]> => groupTabs(tabs, tabShareToken);

/** 画面に出す数：共有ページのタブと、そのうち閉じられる重複（ピン留めは数えない） */
export function countShareTabs(tabs: readonly PageTab[]): { total: number; duplicates: number } {
  let total = 0;
  let duplicates = 0;
  for (const list of groupShareTabs(tabs).values()) {
    total += list.length;
    duplicates += splitDuplicates(list).dups.length;
  }
  return { total, duplicates };
}

/** 保存されている記録から、形の違うもの・期限を過ぎたもの・多すぎる分を除く */
export function normalizeClosedTabs(stored: unknown, now: number): ClosedTab[] {
  if (!Array.isArray(stored)) return [];
  const since = now - CLOSED_TABS_DAYS * 86_400_000;
  return stored
    .filter(
      (e): e is ClosedTab =>
        typeof e?.url === 'string' &&
        typeof e.token === 'string' &&
        typeof e.title === 'string' &&
        typeof e.at === 'number' &&
        Object.hasOwn(CLOSED_REASONS, e.reason) &&
        e.at >= since,
    )
    .slice(0, CLOSED_TABS_MAX);
}
