/**
 * 共有の見張り。登録した共有を設定の間隔ごとに読み直し、新しく足されたファイルだけを扱う。
 * 流れは shared/watch-runner.ts（テストあり）、決まりは shared/share-watch.ts。ここでは storage・Linkex・キューなどをつなぐだけ。
 * 1分ごとの見回り（index.ts の tick）から checkDueWatches を呼ぶ
 */
import { createGlance, newRev, revFrom } from '../shared/glance';
import { nextCheckAt, normalizeWatches, WATCHES_KEY, WATCHES_REV_KEY, watchTimes, type WatchTimes } from '../shared/share-watch';
import { createWatchRunner } from '../shared/watch-runner';
import { addWalkedToQueue } from './enqueue';
import { start } from './engine';
import { walkShareInTab } from './linkex-tab';
import { notify } from './notify';
import { loadSettings } from './settings-store';
import { inBackground, logEvent, readEngine } from './store';

const glance = createGlance<WatchTimes[]>('watchesGlance', WATCHES_REV_KEY);

const runner = createWatchRunner({
  load: async () => {
    const stored = await chrome.storage.local.get([WATCHES_KEY, WATCHES_REV_KEY]);
    glance.keep(revFrom(stored[WATCHES_REV_KEY]), () => normalizeWatches(stored[WATCHES_KEY]).map(watchTimes));
    return stored[WATCHES_KEY];
  },
  save: (watches) => chrome.storage.local.set({ [WATCHES_KEY]: watches, [WATCHES_REV_KEY]: newRev() }),
  // 見回りからの読み直しは利用者が見ていないときに動くので、固定タブを新しく開かない
  walk: (token, { background }) => walkShareInTab(token, { fresh: true, noNewTab: background }),
  addToQueue: addWalkedToQueue,
  readEngine,
  start: () => start({ auto: true }),
  notify,
  log: logEvent,
  intervalHours: async () => (await loadSettings()).watchIntervalHours,
  background: inBackground,
});

export const { addWatches, importWatches, removeWatch, setWatchMode, addPending, dismissPending, checkWatchesNow } = runner;

/** 間隔が過ぎた共有を読み直す（1分ごとの見回りから呼ぶ）。無いと分かれば、見張りの一覧の全体は読まない */
export async function checkDueWatches(): Promise<void> {
  const times = await glance.read();
  if (times) {
    const intervalMs = (await loadSettings()).watchIntervalHours * 3_600_000;
    if (!times.some((t) => nextCheckAt(t, intervalMs) <= Date.now())) return;
  }
  await runner.checkDueWatches();
}
