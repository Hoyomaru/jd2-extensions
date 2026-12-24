/** 自分のストレージ（Linkex）の容量：保存に使ってよい量・大きすぎるファイル・残ったファイルの片付け */
import { errorText } from '../shared/error-text';
import { formatBytes, isFolder, unwrapFile } from '../shared/files';
import type { QueueItem } from '../shared/queue';
import { pickLeftovers } from '../shared/scheduler';
import { api, collectPages } from './api';
import { logEvent, readEngine } from './store';

/** 保存中のコピーの合計の上限（Linkexの容量の空きがこれより少なければ、空きのほうに合わせる） */
const STORAGE_CAP_BYTES = 5 * 1024 ** 3;

/**
 * 自分のストレージのルートとゴミ箱に残ったファイルを完全削除する（設定でオンにしたときだけ）。
 * キューの件のコピーとして決まっているものは消さない。消した数を返す
 */
export async function cleanupLeftovers(items: readonly QueueItem[]): Promise<number> {
  const claimed = new Set(items.filter((i) => i.destFileId).map((i) => String(i.destFileId)));
  let count = 0;
  let bytes = 0;
  try {
    const root = (await collectPages((page) => api.myFiles(undefined, page))).map(unwrapFile);
    for (const f of pickLeftovers(root, claimed, isFolder)) {
      if ((await readEngine()).paused) break;
      try {
        await api.moveToTrash(String(f.id));
      } catch {
        // ゴミ箱に移せなくても、完全削除を試す
      }
      await api.deleteForever(String(f.id));
      count++;
      bytes += Number(f.size) || 0;
    }
    const trash = (await collectPages((page) => api.trashList(page))).map(unwrapFile);
    for (const f of pickLeftovers(trash, claimed, isFolder)) {
      if ((await readEngine()).paused) break;
      await api.deleteForever(String(f.id));
      count++;
      bytes += Number(f.size) || 0;
    }
  } catch (e) {
    await logEvent('warn', `残ったファイルの片付けに失敗しました: ${errorText(e)}`);
  }
  if (count > 0)
    await logEvent('info', `自分のストレージに残っていたファイルを ${count}件（${formatBytes(bytes)}）完全削除しました`);
  return count;
}

/** 保存中のコピーに使ってよい容量。5GBとLinkexの空き容量の小さいほう */
export async function storageBudget(): Promise<number> {
  try {
    const usage = await api.usage();
    if (usage.totalSpace > 0) return Math.min(STORAGE_CAP_BYTES, Math.max(0, usage.totalSpace - (usage.usedSpace ?? 0)));
  } catch {
    // 調べられなければ上限だけで進める（足りなければLinkexが容量不足と返す）
  }
  return STORAGE_CAP_BYTES;
}

/** ファイルが容量の上限そのものより大きいか（確認できなければ false） */
export async function largerThanStorage(item: QueueItem): Promise<boolean> {
  if (item.size === null) return false;
  try {
    const usage = await api.usage();
    return usage.totalSpace > 0 && item.size > usage.totalSpace;
  } catch {
    return false;
  }
}
