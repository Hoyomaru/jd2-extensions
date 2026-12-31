/**
 * 拡張機能のフォルダが新しい版に入れ替わったら、自分で読み込み直す（「再読み込み」を押さなくてよいように）。
 * 決まり（いつ・何を確かめるか）は gofile-jd2-manager と共通の packages/jd2-common/src/self-update.ts。
 * ここでは chrome API・キュー・専用ページにつなぐだけ。1分ごとの見回り（index.ts の tick）から呼ぶ
 */
import { createSelfUpdate, type SelfUpdateRecord } from '../../../../packages/jd2-common/src/self-update.ts';
import type { Request } from '../shared/messages';
import { engineActive } from './engine';
import { closeOwnLinkexTab, linkexIdle } from './linkex-tab';
import { notify } from './notify';
import { logEvent } from './store';

const RECORD_KEY = 'selfUpdate';
/** 読み込み直す前に開いていた自分のページ（読み込み直すとブラウザが閉じるので、あとで開き直す） */
const PAGES_KEY = 'selfUpdatePages';

interface OpenPage {
  url: string;
  windowId: number;
  index: number;
  active: boolean;
}

/**
 * 途中で切れても困らない、読むだけの頼み。開いたままの専用ページが繰り返し送り、JD2 が応えない間は返事も遅いので、
 * 処理中に数えると、いつまでも切り替えられない
 */
const READ_ONLY: ReadonlySet<Request['type']> = new Set(['jd.active', 'jd.info', 'settings.get']);

/** 画面・共有ページのパネルに、まだ返事をしていない頼みの数（読むだけのものは除く） */
let handling = 0;
/** 頼みを処理している間、読み込み直さないようにする */
export async function whileHandling<T>(type: Request['type'], work: Promise<T>): Promise<T> {
  if (READ_ONLY.has(type)) return work;
  handling++;
  try {
    return await work;
  } finally {
    handling--;
  }
}

/** タブで開いている自分のページ（専用ページ）。タブの URL を読む tabs 権限が無いので、getContexts で探す */
async function ownPages(): Promise<OpenPage[]> {
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
  const pages = await Promise.all(
    contexts.map(async ({ tabId, documentUrl: url }): Promise<OpenPage | undefined> => {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      return tab && url ? { url, windowId: tab.windowId, index: tab.index, active: tab.active } : undefined;
    }),
  );
  return pages.filter((p) => p !== undefined);
}

/** 利用者が今見ている（いちばん手前のウィンドウの、表に出ている）ページか */
async function beingViewed(page: OpenPage): Promise<boolean> {
  if (!page.active) return false;
  const window = await chrome.windows.get(page.windowId).catch(() => undefined);
  return window?.focused === true;
}

/**
 * 読み込み直すと困る間か。キューを処理しているとき・頼みを処理しているとき・Linkex を呼んでいるとき・
 * ポップアップか専用ページを見ているとき
 */
async function busy(): Promise<boolean> {
  if (handling > 0 || !linkexIdle() || (await engineActive())) return true;
  const popups = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.POPUP] });
  if (popups.length > 0) return true;
  return (await Promise.all((await ownPages()).map(beingViewed))).includes(true);
}

async function reload(version: string): Promise<void> {
  // 自分で開いた固定タブは、読み込み直すと自分のものと分からなくなって残るので、先に閉じる
  await closeOwnLinkexTab();
  const pages = await ownPages();
  if (pages.length) await chrome.storage.local.set({ [PAGES_KEY]: pages });
  await logEvent('info', `新しい版（${version}）が入ったので、拡張機能を読み込み直します`);
  chrome.runtime.reload();
}

/** 拡張機能のフォルダにあるファイルを、今の中身で読む。無ければ null */
export const readOwnFile = (path: string): Promise<string | null> =>
  fetch(chrome.runtime.getURL(path), { cache: 'no-store' }).then(
    (r) => (r.ok ? r.text() : null),
    () => null,
  );

export const checkSelfUpdate = createSelfUpdate({
  loaded: () => chrome.runtime.getManifest().version,
  read: readOwnFile,
  busy,
  load: async () => (await chrome.storage.local.get(RECORD_KEY))[RECORD_KEY] as SelfUpdateRecord | undefined,
  save: (record) => chrome.storage.local.set({ [RECORD_KEY]: record }),
  notice: async (version) => {
    await logEvent('info', `新しい版（${version}）が入りました。今の処理が終わったら切り替えます`);
    await notify(
      'update',
      `新しい版（${version}）が入りました`,
      '今の処理が終わったら、自動で切り替わります。急ぐときは「一時停止」を押し、専用ページから離れてください',
    );
  },
  reload,
});

/** 読み込み直す前に開いていた専用ページを、同じ場所に開き直す（インストール・更新のときに呼ぶ） */
export async function reopenPages(): Promise<void> {
  const pages = (await chrome.storage.local.get(PAGES_KEY))[PAGES_KEY] as OpenPage[] | undefined;
  if (!pages) return;
  await chrome.storage.local.remove(PAGES_KEY);
  for (const page of pages) {
    // ウィンドウがもう無ければ、開き直さない
    await chrome.tabs.create(page).catch(() => undefined);
  }
}
