/** 重複タブの決まり（どれを残して、どれを閉じるか）。2つの拡張機能の自動・手動の整理と、画面の件数で使う */

export interface TabLike {
  id?: number;
  pinned: boolean;
}

/** タブを、中身の印（keyOf）ごとにまとめる。印が null のタブ（対象外のページ）は入れない */
export function groupTabs<T>(tabs: readonly T[], keyOf: (tab: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const tab of tabs) {
    const key = keyOf(tab);
    if (!key) continue;
    const list = groups.get(key);
    if (list) list.push(tab);
    else groups.set(key, [tab]);
  }
  return groups;
}

/**
 * 同じ中身のタブのうち「最初に開いたタブ」（id が最小）を残す。
 * ピン留めタブは閉じない。ピン留めがあれば、それを優先して残す
 */
export function splitDuplicates<T extends TabLike>(list: readonly T[]): { keep: T; dups: T[] } {
  const sorted = [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.id! - b.id!);
  return { keep: sorted[0]!, dups: sorted.slice(1).filter((t) => !t.pinned) };
}
