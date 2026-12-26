// ---- メッセージ ----
// content script・ポップアップ・設定の画面から届く形。type ごとに中身を確かめてから、各モジュールへ渡す
import { browser, type Browser } from 'wxt/browser';
import type { LogEntry } from '@/utils/settings';
import { buttonState, sendFromButton, setButton } from './button';
import { enqueue, errorText } from './core';
import { clearRecords } from './log';
import { handleNotFound } from './close';
import { checkJd, importDone, settleOne } from './done';
import {
  checkCnl,
  clearHistory,
  clearUnsent,
  dropUnsent,
  rememberPassword,
  resendUnsent,
  sendAgain,
  sendFromPage,
  sendList,
  sendPage,
} from './send';
import { forgetRetry, handleTooMany, retryGaveUp } from './retry';
import { setPassword } from './password';
import { getSites, refreshPlugins } from './plugins';
import { openList, startReopen } from './open';
import { clearQueue, pauseQueue, resumeQueue } from './queue';
import { startScan } from './scan';
import { getStatus } from './status';

type Message = { type?: unknown; [key: string]: unknown };
type Sender = Browser.runtime.MessageSender;
type Respond = (response?: unknown) => void;

// 失敗したら { error } で応える
const reply = (p: Promise<unknown>, sendResponse: Respond) =>
  p.then(sendResponse, (e: unknown) => sendResponse({ error: errorText(e) }));

// 拡張機能の中のページ（ポップアップ・設定の画面）から
const fromExtension = (sender: Sender) => !!sender.url?.startsWith(browser.runtime.getURL('/'));
// Gofile のページの content script（ブリッジ）から
const fromGofilePage = (sender: Sender) =>
  sender.tab?.id != null && /^https:\/\/(www\.)?gofile\.io\//.test(sender.url ?? sender.tab.url ?? '');

// ポップアップ・設定の画面からだけ受け付ける頼み。ほかから届いたら何もしない（応えない）。
// cnlCheck はページの中の画面からも届く（PAGE_REQUESTS）ので、ここには入れず、下でそれぞれ確かめる
const EXTENSION_ONLY = new Set([
  'scanAll',
  'status',
  'reopen',
  'openList',
  'sendList',
  'sendPage',
  'resendUnsent',
  'clearUnsent',
  'setButton',
  'refreshPlugins',
  'retryGaveUp',
  'focusTab',
  'queuePause',
  'queueResume',
  'queueClear',
  'clearLog',
  'clearDone',
  'checkJd',
  'importDone',
  'jdSendAgain',
  'jdMarkDone',
  'jdForget',
]);

// ページの中の画面からの頼み（src/utils/cnl.ts の PAGE_REQUESTS）。知らない種類なら null
function onPageRequest(msg: Message, sender: Sender): Promise<unknown> | null {
  const tab = { id: sender.tab?.id, url: sender.url ?? sender.tab?.url };
  switch (msg.type) {
    case 'cnlSend':
      return sendFromPage(msg, tab);
    case 'cnlCheck':
      return checkCnl();
    case 'cnlResend':
      return resendUnsent();
    case 'cnlDropUnsent':
      return dropUnsent(msg.id).then((count) => ({ count }));
    case 'cnlClearUnsent':
      return clearUnsent().then((count) => ({ count }));
    case 'cnlClearHistory':
      return clearHistory().then(() => ({}));
    case 'cnlPassword':
      return rememberPassword(msg.ids, msg.password).then(() => ({}));
    default:
      return null;
  }
}

// ページのボタンの ×。そのサイトではもう出さない
async function hideFromButton(url: string | undefined): Promise<object> {
  const site = (await getSites()).match(url)?.site;
  if (site) await setButton(site, false);
  return {};
}

// 返事を待たせている頼みの数。0 でない間は、自分を読み込み直さない（self-update.ts）
let replying = 0;
export const isReplying = (): boolean => replying > 0;

// 戻り値 true: あとで sendResponse する（Chrome の決まり）
export function onMessage(msg: Message, sender: Sender, sendResponse: Respond): true | undefined {
  let counted = false;
  const later = receive(msg, sender, (response) => {
    if (counted) replying--;
    counted = false;
    sendResponse(response);
  });
  if (later) {
    counted = true;
    replying++;
  }
  return later;
}

function receive(msg: Message, sender: Sender, sendResponse: Respond): true | undefined {
  if (typeof msg?.type === 'string' && EXTENSION_ONLY.has(msg.type) && !fromExtension(sender)) return;
  const tabId = sender.tab?.id;
  if (msg?.type === 'notFound' && tabId != null) {
    enqueue(() => handleNotFound(tabId, msg.contentId));
    return;
  }
  if (msg?.type === 'scanAll') {
    sendResponse(startScan());
    return;
  }
  // ---- 対応サイトのページの中のボタン（src/entrypoints/page-button.ts）----
  // 使うのは、送り主のタブの URL だけ（ページから届いた中身で、何を送るかは決めない）。いちばん外側のページからだけ受け付ける
  if (typeof msg?.type === 'string' && msg.type.startsWith('button')) {
    if (tabId == null || sender.frameId !== 0) return undefined;
    const tab = { id: tabId, url: sender.tab?.url ?? sender.url };
    if (msg.type === 'buttonState') reply(buttonState(tab.url), sendResponse);
    else if (msg.type === 'buttonSend') reply(sendFromButton(tab, msg.again === true), sendResponse);
    else if (msg.type === 'buttonHide') reply(hideFromButton(tab.url), sendResponse);
    else return undefined;
    return true;
  }
  // ---- JD2 へ送る（Gofile のページの中の画面から、ブリッジを通して届く）----
  if (typeof msg?.type === 'string' && msg.type.startsWith('cnl') && fromGofilePage(sender)) {
    const p = onPageRequest(msg, sender);
    if (!p) return undefined;
    reply(p, sendResponse);
    return true;
  }
  if (msg?.type === 'openOptions' && (fromGofilePage(sender) || fromExtension(sender))) {
    reply(
      browser.runtime.openOptionsPage().then(() => ({})),
      sendResponse,
    );
    return true;
  }
  // 送る設定の画面の「つながるか確かめる」（接続先を渡す）
  if (msg?.type === 'cnlCheck' && fromExtension(sender)) {
    reply(checkCnl(String(msg.url ?? '')), sendResponse);
    return true;
  }
  // JD2 につながるか確かめる（拡張機能の中の設定の画面から）
  if (msg?.type === 'checkJd') {
    reply(checkJd(String(msg.url ?? '')), sendResponse);
    return true;
  }
  // 履歴と済みの記録を消す（ポップアップのボタン）
  if (msg?.type === 'clearLog' || msg?.type === 'clearDone') {
    reply(
      clearRecords(msg.type === 'clearLog' ? 'log' : 'done').then(() => ({})),
      sendResponse,
    );
    return true;
  }
  if (msg?.type === 'password' && tabId != null && typeof msg.contentId === 'string' && msg.contentId) {
    const contentId = msg.contentId;
    enqueue(() => setPassword(tabId, contentId));
    return;
  }
  if (msg?.type === 'passwordDone' && tabId != null) {
    enqueue(() => setPassword(tabId, null));
    return;
  }
  if (msg?.type === 'focusTab' && Number.isInteger(msg.tabId)) {
    browser.tabs
      .update(msg.tabId as number, { active: true })
      .then((t) => t && browser.windows.update(t.windowId, { focused: true }))
      .catch(() => {})
      .finally(() => sendResponse({}));
    return true;
  }
  // loaded・tooMany は、/d/<id> の新しいページが始まるたびに content script が 1 回送る。
  // パスワード待ちの記録はここで消す（まだ待っていれば content script が続けて password を送り直す）。
  // onUpdated の status: 'loading' は、ページの中で URL だけが変わった時（pushState・ハッシュ・戻る）にも
  // 出るので、そちらでは消さない（content script は同じ ID を知らせ直さないので、待っているのに記録が消える）
  if (msg?.type === 'loaded' && tabId != null) {
    enqueue(() => forgetRetry(tabId));
    enqueue(() => setPassword(tabId, null));
    return;
  }
  if (msg?.type === 'tooMany' && tabId != null) {
    enqueue(() => setPassword(tabId, null));
    enqueue(() => handleTooMany(tabId)).then(sendResponse);
    return true;
  }
  if (msg?.type === 'reopen') {
    const entries = Array.isArray(msg.entries) ? (msg.entries as LogEntry[]) : [];
    startReopen(entries, !!msg.focus).then(sendResponse);
    return true;
  }
  if (msg?.type === 'openList') {
    reply(openList(String(msg.text || '')), sendResponse);
    return true;
  }
  // ポップアップの「JD2 へ送る」
  if (msg?.type === 'sendList') {
    const prior = msg.prior === 'skip' || msg.prior === 'send' ? msg.prior : 'ask';
    reply(sendList(String(msg.text || ''), { bareIds: 'digit', prior }), sendResponse);
    return true;
  }
  // ポップアップの、今見ているページの「JD2 へ送る」
  if (msg?.type === 'sendPage') {
    const prior = msg.prior === 'send' ? 'send' : 'ask';
    const target = Number.isInteger(msg.tabId) ? { tabId: msg.tabId as number } : {};
    reply(sendPage(String(msg.url || ''), { prior, ...target }), sendResponse);
    return true;
  }
  // ポップアップの「未送信」。送り直す・まとめて捨てる
  if (msg?.type === 'resendUnsent' || msg?.type === 'clearUnsent') {
    reply(msg.type === 'resendUnsent' ? resendUnsent() : clearUnsent().then((count) => ({ count })), sendResponse);
    return true;
  }
  // ページの中のボタンを、そのサイトで出す・出さない（ポップアップ・設定の画面）
  if (msg?.type === 'setButton' && typeof msg.site === 'string') {
    reply(
      setButton(msg.site, msg.on === true).then(() => ({})),
      sendResponse,
    );
    return true;
  }
  // 対応サイトの一覧を取り直す（設定の画面）
  if (msg?.type === 'refreshPlugins') {
    reply(refreshPlugins(), sendResponse);
    return true;
  }
  // JD2 の一覧（待ち・確かめられなかった）の 1 件を片付ける（ポップアップ）
  if (msg?.type === 'jdSendAgain') {
    reply(sendAgain(msg.id), sendResponse);
    return true;
  }
  if ((msg?.type === 'jdMarkDone' || msg?.type === 'jdForget') && typeof msg.id === 'string') {
    reply(
      settleOne(msg.id, { done: msg.type === 'jdMarkDone' }).then(() => ({})),
      sendResponse,
    );
    return true;
  }
  // 待ち行列の一時停止・再開・中止（ポップアップ）
  if (msg?.type === 'queuePause' || msg?.type === 'queueResume' || msg?.type === 'queueClear') {
    const run = msg.type === 'queuePause' ? pauseQueue : msg.type === 'queueResume' ? resumeQueue : clearQueue;
    reply(
      run().then(() => ({})),
      sendResponse,
    );
    return true;
  }
  if (msg?.type === 'retryGaveUp') {
    retryGaveUp().then(sendResponse);
    return true;
  }
  if (msg?.type === 'status') {
    getStatus().then(sendResponse);
    return true;
  }
  // 済みの記録の読み込み（拡張機能の中の設定の画面から）。Gofile のページの content script などからは受け付けない
  if (msg?.type === 'importDone') {
    reply(importDone(msg.done), sendResponse);
    return true;
  }
  return undefined;
}
