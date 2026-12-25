/** 画面を開かずにリンクを足すとき（右クリックメニュー・受け口）に共通の、結果の文と開始のしかた */
import { errorText } from '../shared/error-text';
import { formatBytes } from '../shared/files';
import type { EnqueueResult } from '../shared/messages';
import { start } from './engine';
import { loadSettings } from './settings-store';
import { readEngine } from './store';

/** 足した結果の文 */
export function addedText(r: EnqueueResult): string {
  const parts = [`${r.added}件（${formatBytes(r.addedBytes)}）を追加しました`];
  if (r.alreadyQueued) parts.push(`すでにあった ${r.alreadyQueued}件`);
  if (r.sameContent) parts.push(`同じ中身のため省いた ${r.sameContent}件`);
  if (r.failed.length) parts.push(`開けなかった共有 ${r.failed.length}件`);
  if (r.incomplete.length) parts.push(`一部を読み切れなかった共有 ${r.incomplete.length}件（読めた分を追加）`);
  return parts.join('・');
}

/** 設定でオンなら、止まっている処理を始める。したこと（始められなかった理由）の文を返す。何もしなければ null */
export async function startAfterAdd(): Promise<string | null> {
  const { autoStartOnAdd } = await loadSettings();
  if (!autoStartOnAdd || !(await readEngine()).paused) return null;
  try {
    await start();
    return '処理を開始しました';
  } catch (e) {
    // 追加はできているので、追加の失敗とは分けて知らせる
    return `開始できませんでした: ${errorText(e)}`;
  }
}
