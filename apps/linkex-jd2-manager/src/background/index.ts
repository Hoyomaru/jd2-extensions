import type { Request, Response, ResponseMap } from '../shared/messages';
import { FINISHED_STATES, type QueueItem } from '../shared/queue';
import { setSharePriority } from '../shared/scheduler';
import { removePlan, retryPatch, sharedCopies } from '../shared/item-transitions';
import type { Settings } from '../shared/settings';
import { loadSettings, saveSettings } from './settings-store';
import { closeUnusedPages, kick, pause, resumeAfterJdDown, start } from './engine';
import { refreshDownloads, resumeHeld } from './jd-monitor';
import { addWalkedToQueue, enqueueShares } from './enqueue';
import { checkInbox } from './inbox';
import { callLinkex, ensureLinkexTab, walkShareInTab, watchTabs } from './linkex-tab';
import { getInfo, queryLinks, totalSpeed } from './jd2';
import {
  clearEvents,
  clearHashes,
  importHashes,
  inBackground,
  logLater,
  mutateQueue,
  readEngine,
  peekQueue,
  removeHashes,
} from './store';
import { watchBadge } from './badge';
import { createMenus, setupMenuClicks } from './menus';
import { setupNotificationClick } from './notify';
import { installOriginRule } from './origin-rule';
import { checkOwnedFiles } from './owned-files';
import { checkSelfUpdate, reopenPages, whileHandling } from './self-update';
import { checkTrafficNow, maintainAccounts } from './account-maintenance';
import { importAccounts, loadRecords, readAccounts, updateRecord } from './linkex-accounts';
import { accountWarnings } from '../shared/accounts';
import { singleTopFolder } from '../shared/files';
import { checkJdUrl } from '../shared/jd-url';
import { checkInboxUrl } from '../../../../packages/jd2-common/src/inbox.ts';
import {
  addPending,
  addWatches,
  checkDueWatches,
  checkWatchesNow,
  dismissPending,
  importWatches,
  removeWatch,
  setWatchMode,
} from './watch';
import { diagnose } from './diagnose';
import { clearClosedTabs, closeAddedTab, reopenClosedTab, tidyShareTabs, watchShareTabs } from './share-tabs';
import { errorText } from '../shared/error-text';
import { messageAllowed } from '../shared/message-guard';

/**
 * Service Worker の入り口（entrypoints/background.ts から呼ぶ）。イベントの登録は、起きてすぐ・待たずにここで全部行う。
 * WXT がビルド中にこのファイルを読み込むので、chrome API は読み込んだだけでは呼ばない
 */
export function startBackground(): void {
  const self = { id: chrome.runtime.id, pageOrigin: chrome.runtime.getURL('') };

  chrome.runtime.onMessage.addListener((message: Request, sender, sendResponse) => {
    // 共有ページ（Linkex のページの中のコンテンツスクリプト）からは、パネルが使う種類だけ受ける（shared/message-guard.ts）
    if (!messageAllowed(message?.type, sender, self)) {
      sendResponse({ ok: false, error: '受け付けない頼みです' } satisfies Response);
      return false;
    }
    whileHandling(message.type, handle(message, sender.tab?.id))
      .then((data) => sendResponse({ ok: true, data } satisfies Response))
      .catch((e: unknown) => sendResponse({ ok: false, error: errorText(e) } satisfies Response));
    return true; // 非同期で応答する
  });

  // JD2に断られないよう、JD2へのリクエストから Origin を外す（Service Worker が起きるたびに入れ直す）
  inBackground('JD2へのリクエストの Origin を外す決まりの登録', installOriginRule());

  // Service Worker が止められても、1分ごとに起きて続きを再開する。
  // 起きるたびに作り直すと周期の起点が今に戻ってしまうので、なければ作る
  inBackground(
    '1分ごとの見回りの登録',
    chrome.alarms.get('tick').then(async (alarm) => {
      if (!alarm) await chrome.alarms.create('tick', { periodInMinutes: 1 });
    }),
  );
  // 画面からのメッセージなどで起きたときも、見回りを待たずに続きを再開する（動いていれば何もしない）
  inBackground('続きの再開', resumeIfRunning());
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== 'tick') return;
    // 今使っていないアカウントの期限の延長と、尽きたアカウントの転送量の確認（1時間ごと）
    inBackground('アカウントの見回り', maintainAccounts());
    // 見張っている共有のうち、間隔が過ぎたものを読み直す
    inBackground('見張っている共有の読み直し', checkDueWatches());
    // 受け口に届いたリンク（設定で接続先を入れたときだけ）
    inBackground('受け口に届いたリンクの追加', checkInbox());
    // 道具（tools/linkex-owned）が置いた、手元にあるファイルの記録
    inBackground('手元にあるファイルの記録の取り込み', checkOwnedFiles());
    // 拡張機能のフォルダが新しい版に入れ替わっていれば、手が空いているときに読み込み直す
    inBackground('新しい版の確かめ', checkSelfUpdate());
    inBackground(
      '1分ごとの見回り',
      readEngine().then(async (engine) => {
        if (!engine.paused) kick();
        else {
          await refreshDownloads().catch(() => undefined);
          await resumeAfterJdDown();
          await closeUnusedPages();
        }
      }),
    );
  });
  chrome.runtime.onStartup.addListener(() => inBackground('続きの再開', resumeIfRunning()));

  // ツールバーの残り件数・右クリックメニュー・通知のクリック
  watchBadge();
  setupMenuClicks();
  setupNotificationClick((tab) => openDashboard(tab));
  chrome.runtime.onInstalled.addListener(() => {
    // 右クリックメニューは、古い版の記録の移し替えに失敗しても必ず作る
    createMenus();
    inBackground('専用ページの開き直し', reopenPages());
    // 移し替えに失敗しても、続きの再開はする
    inBackground(
      'インストール・更新のときの続きの再開',
      migrateOldItems()
        .catch((e) => logLater('warn', `古い版の記録を今の形に移せませんでした: ${errorText(e)}`))
        .then(() => resumeIfRunning()),
    );
  });
  watchTabs();
  watchShareTabs();
}

/** 古い版の記録を今の形に移す */
function migrateOldItems(): Promise<void> {
  // Motrix版で渡したダウンロードは、Motrixの中で最後まで続くので、こちらでは完了扱いにする
  return mutateQueue((items) => {
    for (const item of items) {
      const old = item as QueueItem & { gid?: string };
      if (old.gid !== undefined) {
        if (item.state === 'downloading') {
          Object.assign(item, { state: 'done', note: 'Motrix版で渡した分（確認なし）', updatedAt: Date.now() });
        }
        delete old.gid;
      }
    }
  });
}

/** 専用ページを開く。すでに開いていればそのタブを前に出す */
async function openDashboard(tab?: string): Promise<true> {
  const base = chrome.runtime.getURL('dashboard.html');
  const url = tab ? `${base}#${tab}` : undefined;
  // 開いている自分のページは getContexts で探す（タブの URL を読む tabs 権限を持たないため）。
  // タブを切り替えた後は末尾に #log などが付くので、前方一致で探す
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
  const existing = contexts.find((c) => c.tabId >= 0 && c.documentUrl?.startsWith(base));
  if (existing) {
    await chrome.tabs.update(existing.tabId, url ? { active: true, url } : { active: true });
    if (existing.windowId >= 0) await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: url ?? base });
  }
  return true;
}

async function resumeIfRunning() {
  const engine = await readEngine();
  if (!engine.paused) kick();
}

/** メッセージの種類ごとの受け持ち。応答の形は messages.ts の ResponseMap に合わせる（合わなければ型で分かる） */
type Handlers = {
  [K in Request['type']]: (
    req: Extract<Request, { type: K }>,
    /** 頼んできたタブ（共有ページのパネルから頼まれたとき、そのページの中で共有を読むのに使う） */
    pageTabId?: number,
  ) => Promise<ResponseMap[K]>;
};

const handlers: Handlers = {
  'linkex.call': async (req) => {
    const result = await callLinkex(
      { method: req.method, path: req.path, params: req.params, data: req.data },
      { noNewTab: req.noNewTab },
    );
    if (!result.ok) {
      throw new Error(`${result.error}${result.detail ? ` ${JSON.stringify(result.detail)}` : ''}`);
    }
    return result.data;
  },
  'linkex.openTab': async () => {
    const tabId = await ensureLinkexTab();
    await chrome.tabs.update(tabId, { active: true });
    return tabId;
  },
  'jd.info': () => getInfo(),
  'jd.active': async () => {
    const ids = (await peekQueue()).filter((i) => i.state === 'downloading' && i.jdId).map((i) => i.jdId!);
    // 画面の状態確認は、JD2 が落ちていることを早く見せたいので呼び直しを少なくする
    const [links, speed] = await Promise.all([queryLinks(ids, { quick: true }), totalSpeed({ quick: true })]);
    return {
      downloadSpeed: speed || 0,
      active: links
        .filter((l) => !l.finished)
        .map((l) => ({
          jdId: String(l.uuid),
          totalLength: l.bytesTotal ?? 0,
          completedLength: l.bytesLoaded ?? 0,
          downloadSpeed: l.speed ?? 0,
        })),
    };
  },

  'queue.add': (req, pageTabId) => enqueueShares(req.text, pageTabId),
  'share.walk': async (req, pageTabId) => {
    const res = await walkShareInTab(req.token, { pageTabId, path: req.path });
    if (!res.ok) throw new Error(res.error);
    // 共有全体を読んだときは、ファイルが全部1つのフォルダの下にあるかで決める（フォルダから読んだときはページが決める）
    return {
      shareName: res.shareName,
      files: res.files,
      collapseRoot: res.collapseRoot ?? singleTopFolder(res.files) !== null,
      ...(res.truncated ? { truncated: res.truncated } : {}),
    };
  },
  'queue.addFiles': (req) =>
    addWalkedToQueue([{ token: req.token, shareName: req.shareName, files: req.files, collapseRoot: req.collapseRoot }]),
  'dashboard.open': (req) => openDashboard(req.tab),
  'queue.start': () => start(),
  'queue.pause': () => pause(),
  'queue.retry': (req) =>
    mutateQueue((items) => {
      const item = items.find((i) => i.id === req.id);
      if (item) retryItem(item, sharedCopies(items));
    }),
  'queue.retryFailed': (req) =>
    mutateQueue((items) => {
      let n = 0;
      const shared = sharedCopies(items);
      for (const item of items) {
        if (item.state === 'error' && (!req.token || item.shareToken === req.token) && retryItem(item, shared)) n++;
      }
      return n;
    }),
  'queue.resumeHeld': () => resumeHeld(),
  'queue.prioritize': (req) => mutateQueue((items) => setSharePriority(items, req.token, req.on)),
  'queue.remove': (req) => mutateQueue((items) => removeItems(items, new Set([req.id]))),
  'queue.removeMany': (req) => mutateQueue((items) => removeItems(items, new Set(req.ids))),
  'queue.clearFinished': () =>
    mutateQueue((items) => {
      const keep = items.filter((i) => !FINISHED_STATES.includes(i.state));
      items.splice(0, items.length, ...keep);
    }),

  'events.clear': () => clearEvents(),
  'hashes.clear': () => clearHashes(),
  'hashes.remove': (req) => removeHashes(req.hashes),
  'hashes.import': (req) => importHashes(req.hashes),
  'settings.get': () => loadSettings(),
  'settings.set': (req) => setSettings(req.patch),
  'config.import': async (req) => {
    await setSettings(req.settings);
    return { watches: await importWatches(req.watches) };
  },
  diagnose: () => diagnose(),
  'accounts.list': async () => {
    const [snapshot, settings] = await Promise.all([readAccounts({ fresh: true, noNewTab: true }), loadSettings()]);
    const records = await loadRecords();
    return {
      snapshot,
      records,
      disabled: settings.accountsDisabled,
      switchAccounts: settings.switchAccounts,
      // 一覧が読めないときは「消えた」と決めつけない
      warnings: snapshot ? accountWarnings(snapshot, records, Date.now()) : [],
    };
  },
  'accounts.setEnabled': async (req) => {
    const disabled = new Set((await loadSettings()).accountsDisabled);
    if (req.on) disabled.delete(req.uid);
    else disabled.add(req.uid);
    await saveSettings({ accountsDisabled: [...disabled] });
  },
  'accounts.forget': (req) => updateRecord(req.uid, null),
  'accounts.import': (req) => importAccounts(req.accounts),
  'accounts.checkTraffic': (req) => checkTrafficNow(req.uid),

  'watch.add': (req) => addWatches(req.text, req.mode),
  'watch.remove': (req) => removeWatch(req.token),
  'watch.setMode': (req) => setWatchMode(req.token, req.mode),
  'watch.check': (req) => checkWatchesNow(req.token),
  'watch.addPending': (req) => addPending(req.token),
  'watch.dismiss': (req) => dismissPending(req.token),

  'tabs.tidy': () => tidyShareTabs(),
  'tabs.reopen': (req) => reopenClosedTab(req.url, req.at),
  'tabs.clearClosed': () => clearClosedTabs(),
  'tabs.closeAdded': (req, pageTabId) => closeAddedTab(pageTabId, req.token),
};

/** 設定を書き換える。呼べない接続先は保存しない（保存すると、開始してから「つながらない」としか分からない） */
async function setSettings(patch: Partial<Settings>): Promise<Settings> {
  const checked = { ...patch };
  if (patch.jdUrl !== undefined) {
    const jd = checkJdUrl(patch.jdUrl);
    if (!jd.ok) throw new Error(jd.error);
    checked.jdUrl = jd.url;
  }
  if (patch.inboxUrl !== undefined) {
    const inbox = checkInboxUrl(patch.inboxUrl);
    if (!inbox.ok) throw new Error(inbox.error);
    checked.inboxUrl = inbox.url;
  }
  const saved = await saveSettings(checked);
  // 受け口を使い始めたときは、次の見回りを待たずに取りに行く
  if (checked.inboxUrl) inBackground('受け口に届いたリンクの追加', checkInbox());
  return saved;
}

async function handle(req: Request, pageTabId?: number): Promise<unknown> {
  // 種類ごとの型は handlers の定義で確かめてあるので、ここでは1つの形として呼ぶ
  const handler = handlers[req.type] as ((req: Request, pageTabId?: number) => Promise<unknown>) | undefined;
  // 古い画面（拡張機能を更新する前に開いたページ）から、今はない種類が届くことがある
  if (!handler) throw new Error(`知らないメッセージです: ${String(req.type)}（このページを読み込み直してください）`);
  return handler(req, pageTabId);
}

/**
 * 失敗・省略した件を、もう一度最初からやり直す状態に戻す（item をその場で書き換える）。
 * コピーを持ったまま止まっている件は、コピーを消してから保存し直す（決まりは retryPatch）
 */
function retryItem(item: QueueItem, shared: Set<string>): boolean {
  const patch = retryPatch(item, shared);
  if (!patch) return false;
  Object.assign(item, patch, { updatedAt: Date.now() });
  return true;
}

/**
 * 一覧から外す。保存中・削除中の件は、ストレージにコピーが残らないよう外さない。
 * コピーを持ったまま止まっている件は、コピーを消してから外す（決まりは removePlan）。すぐ外した数を返す
 */
function removeItems(items: QueueItem[], ids: Set<string>): number {
  const plan = removePlan(items, ids);
  const now = Date.now();
  for (const item of items) {
    const patch = plan.patches.get(item.id);
    if (patch) Object.assign(item, patch, { updatedAt: now });
  }
  const gone = new Set(plan.remove);
  const keep = items.filter((i) => !gone.has(i.id));
  items.splice(0, items.length, ...keep);
  return gone.size;
}
