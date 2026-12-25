import { FINISHED_STATES, type QueueItem } from './queue.ts';

/**
 * 全部の件が終わっている（完了・省略だけの）共有。失敗・待ちが1件でもあれば入れない。
 * keep（見張っている共有など）は、終わっていても入れない
 */
export function finishedShares(
  items: readonly Pick<QueueItem, 'shareToken' | 'state'>[],
  keep: ReadonlySet<string> = new Set(),
): Set<string> {
  const finished = new Set<string>();
  const open = new Set<string>();
  for (const { shareToken, state } of items) (FINISHED_STATES.includes(state) ? finished : open).add(shareToken);
  for (const token of finished) if (open.has(token) || keep.has(token)) finished.delete(token);
  return finished;
}
