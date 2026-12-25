/** 全部終わった共有を、キューの一覧から自動で外す（設定でオンにしたときだけ）。落としたファイルと、ダウンロード済みの記録は残す */
import { finishedShares } from '../shared/clear-shares';
import type { QueueItem } from '../shared/queue';
import { normalizeWatches, WATCHES_KEY } from '../shared/share-watch';
import { runtime } from './engine-runtime';
import { loadSettings } from './settings-store';
import { logEvents, removeShares } from './store';

export async function clearFinishedShares(items: readonly QueueItem[]): Promise<void> {
  if (!(await loadSettings()).autoClearShares || finishedShares(items).size === 0) return;
  // 見張っている共有は残す（新着が来たときに、前の分と合わせて見られるように）
  const stored = await chrome.storage.local.get(WATCHES_KEY);
  const watched = new Set(normalizeWatches(stored[WATCHES_KEY]).map((w) => w.token));
  if (finishedShares(items, watched).size === 0) return;
  // 外す直前のキューで決める（調べている間に足された件がある共有は外さない）
  const removed = await removeShares((now) => finishedShares(now, watched));
  const shares = new Map<string, { name: string; count: number }>();
  for (const i of removed) {
    const share = shares.get(i.shareToken) ?? { name: i.shareName || i.shareToken, count: 0 };
    share.count++;
    shares.set(i.shareToken, share);
    if (i.state === 'done') runtime.clearedDone++;
  }
  await logEvents([...shares.values()].map((s) => ['info', `終わった共有「${s.name}」（${s.count}件）を一覧から外しました`]));
}
