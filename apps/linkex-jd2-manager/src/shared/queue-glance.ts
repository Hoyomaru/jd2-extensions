/** キューの要約。アイコンの件数と、JD2 で落としている件があるかを、キュー全体を読まずに答えるためのもの（しくみは glance.ts） */
import { type QueueGroup, type QueueItem, summarizeQueue } from './queue.ts';

export interface QueueGlance {
  counts: Record<QueueGroup, number>;
  /** JD2 で落としている件の、JD2 のリンクID */
  jdIds: string[];
}

/** JD2 に渡してあり、完了を見届けている件か */
export const inJd2 = (item: QueueItem): boolean => item.state === 'downloading' && Boolean(item.jdId);

export function glanceOf(items: readonly QueueItem[]): QueueGlance {
  return { counts: summarizeQueue(items).counts, jdIds: items.filter(inJd2).map((i) => i.jdId!) };
}
