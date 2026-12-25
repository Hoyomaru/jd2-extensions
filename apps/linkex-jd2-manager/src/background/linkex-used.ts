/** Linkex のページ（裏の埋め込み・固定タブ）を最後に使った時刻。しばらく使っていなければ閉じるのに使う */

/** storage.session のキー（Service Worker が止まっても残し、ブラウザを閉じたら消える） */
const USED_AT_KEY = 'linkexUsedAt';
/** 書く間隔。この分だけ、使ってからの時間は長めに出る */
const MARK_INTERVAL_MS = 60_000;
let markedAt = 0;

/** 使ったことを残す（待たない。書けなくても、早めに閉じるだけなので構わない） */
export function markLinkexUsed(): void {
  const now = Date.now();
  if (now - markedAt < MARK_INTERVAL_MS) return;
  markedAt = now;
  void (async () => chrome.storage.session.set({ [USED_AT_KEY]: now }))().catch(() => undefined);
}

/** 最後に使ってからの時間 */
export async function linkexUnusedMs(): Promise<number> {
  const at = (await chrome.storage.session.get(USED_AT_KEY))[USED_AT_KEY] as number | undefined;
  return Date.now() - (at ?? 0);
}
