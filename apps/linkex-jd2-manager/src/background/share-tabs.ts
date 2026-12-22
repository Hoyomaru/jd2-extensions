/**
 * 共有ページのタブの整理：重複を閉じる・キューに追加し終えたタブを閉じる・閉じたタブを開き直す。
 * 決まりは shared/closed-tabs.ts。「最近閉じたタブ」（storage の closedTabs）を書くのはここだけ。
 * ピン留めしたタブは閉じない。拡張機能が使うドライブの固定タブは共有ページではないので、対象に入らない
 */
import { splitDuplicates } from '../../../../packages/jd2-common/src/tabs.ts';
import { createSerial, sleep } from '../shared/async';
import {
  CLOSED_TABS_KEY,
  CLOSED_TABS_MAX,
  type ClosedReason,
  type ClosedTab,
  groupShareTabs,
  normalizeClosedTabs,
  tabShareToken,
} from '../shared/closed-tabs';
import { loadSettings } from './settings-store';
import { inBackground } from './store';

type Tab = chrome.tabs.Tab;

/** URL が変わってから整理するまで（まとめて開いたタブを1回で見るため） */
const TIDY_DELAY_MS = 300;
/** 追加し終えてからタブを閉じるまで（結果の文を少し見せる） */
const CLOSE_DELAY_MS = 1_200;

/** 整理は1つずつ（同時に動くと、残すつもりのタブまで閉じることがある） */
const tidySerial = createSerial();
const recordSerial = createSerial();

const loadClosed = async (): Promise<ClosedTab[]> =>
  normalizeClosedTabs((await chrome.storage.local.get(CLOSED_TABS_KEY))[CLOSED_TABS_KEY], Date.now());

/** 閉じて記録に残す。もう閉じられていれば何もせず false */
async function closeTab(tab: Tab, token: string, reason: ClosedReason): Promise<boolean> {
  try {
    await chrome.tabs.remove(tab.id!);
  } catch {
    return false;
  }
  const entry: ClosedTab = { url: tab.pendingUrl || tab.url || '', token, title: tab.title ?? '', reason, at: Date.now() };
  await recordSerial(async () => {
    await chrome.storage.local.set({ [CLOSED_TABS_KEY]: [entry, ...(await loadClosed())].slice(0, CLOSED_TABS_MAX) });
  });
  return true;
}

/** 見ていた重複タブを閉じる前に、残すタブへ移る。後ろのウィンドウのタブなら、見ているウィンドウは切り替えない */
async function switchToKept(keep: Tab, closing: Tab): Promise<void> {
  if (keep.windowId !== closing.windowId) {
    const focused = await chrome.windows.getLastFocused().catch(() => null);
    if (focused?.id !== closing.windowId) return;
    await chrome.windows.update(keep.windowId, { focused: true }).catch(() => undefined);
  }
  await chrome.tabs.update(keep.id!, { active: true }).catch(() => undefined);
}

/** 同じ共有のタブを1つだけ残して閉じる。only があればその共有だけ。閉じた数を返す */
export function tidyShareTabs(only?: string): Promise<number> {
  return tidySerial(async () => {
    let closed = 0;
    for (const [token, list] of groupShareTabs(await chrome.tabs.query({}))) {
      if (only !== undefined && token !== only) continue;
      const { keep, dups } = splitDuplicates(list);
      const watching = dups.find((t) => t.active);
      if (watching) await switchToKept(keep, watching);
      for (const tab of dups) if (await closeTab(tab, token, 'duplicate')) closed++;
    }
    return closed;
  });
}

/** 共有ページを開いたら、重複を閉じる（設定がオンのとき） */
export function watchShareTabs(): void {
  const waiting = new Set<string>();
  chrome.tabs.onUpdated.addListener((_tabId, info) => {
    const token = info.url ? tabShareToken({ url: info.url, pinned: false }) : null;
    if (!token || waiting.has(token)) return;
    waiting.add(token);
    inBackground(
      '重複タブの整理',
      sleep(TIDY_DELAY_MS).then(async () => {
        waiting.delete(token);
        if ((await loadSettings()).closeDuplicateTabs) await tidyShareTabs(token);
      }),
    );
  });
}

/**
 * 共有ページのパネルから「全部キューに追加」が済んだ。設定がオンなら、少し後にそのタブを閉じる。閉じるつもりなら true。
 * 待つ間に別のページへ移った・ピン留めしたタブは閉じない
 */
export async function closeAddedTab(tabId: number | undefined, token: string): Promise<boolean> {
  if (tabId === undefined || !(await loadSettings()).closeTabAfterAdd) return false;
  const current = async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    return tab && !tab.pinned && tabShareToken(tab) === token ? tab : null;
  };
  if (!(await current())) return false;
  inBackground(
    '追加し終えたタブを閉じること',
    sleep(CLOSE_DELAY_MS).then(async () => {
      const tab = await current();
      if (tab) await closeTab(tab, token, 'added');
    }),
  );
  return true;
}

/** 閉じたタブを開き直し、記録から外す。同じ共有のタブが開いていれば、そのタブへ移る */
export async function reopenClosedTab(url: string, at: number): Promise<void> {
  const entry = (await loadClosed()).find((e) => e.url === url && e.at === at);
  if (!entry) return;
  const open = groupShareTabs(await chrome.tabs.query({})).get(entry.token);
  if (open) {
    const { keep } = splitDuplicates(open);
    await chrome.tabs.update(keep.id!, { active: true });
    await chrome.windows.update(keep.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: entry.url });
  }
  await recordSerial(async () => {
    const left = (await loadClosed()).filter((e) => !(e.url === url && e.at === at));
    await chrome.storage.local.set({ [CLOSED_TABS_KEY]: left });
  });
}

export const clearClosedTabs = (): Promise<void> => recordSerial(() => chrome.storage.local.remove(CLOSED_TABS_KEY));
