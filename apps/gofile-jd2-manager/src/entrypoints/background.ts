// service worker の入り口。処理は src/background/ に役割ごとに分けてあり、ここではイベントの登録だけをする。
//   core       設定・タブの URL・処理の列（enqueue・withLog）
//   log        履歴と済みの記録の読み書き
//   close      タブを閉じて履歴に残す・不存在の報告
//   dedupe     重複タブの整理
//   done       ダウンロード済みの記録（JD2 で落とし終えるのを見届ける）と、済みのタブを閉じる
//   jd2        JD2 のローカル API を呼ぶ（origin-rule：JD2 へのリクエストの Origin を外す決まり）
//   auto-clean 自動の整理（重複・済み）をまとめて動かす
//   retry      Too many requests の再試行
//   password   パスワード待ちの記録
//   open       履歴から開き直す・一覧のリンクをまとめて開く（待ち行列に入れる）
//   queue      待ち行列（storage に残し、上限と間隔を守って開く）
//   menu       右クリックメニュー
//   scan       手動の一括整理
//   status     ポップアップの状況とアイコンのバッジ
//   inbox      リンクの受け口（iPhone などから送ったリンク）から取ってきて送る
//   self-update 拡張機能のフォルダが新しい版に入れ替わったら、自分で読み込み直す
//   plugins    JD2 が対応しているサイトの一覧を、JD2 から取ってきて残す
//   button     対応サイトのページの右下に出す、送るボタン
//   send       JD2 へ送る（Click'n'Load）・未送信の送り直し・送信履歴（cnl：Click'n'Load を呼ぶ）
//   messages   メッセージの受け口
import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { contentIdFromUrl } from '@/utils/gofile';
import { enqueue } from '@/background/core';
import { PRUNE_ALARM, pruneLog } from '@/background/log';
import { forgetAllowed, JD_WATCH_ALARM, resumeWatch, watchPending } from '@/background/done';
import { autoCleanSoon } from '@/background/auto-clean';
import { forgetRetry } from '@/background/retry';
import { setPassword } from '@/background/password';
import { createMenu, handleMenuClick } from '@/background/menu';
import { QUEUE_ALARM, pumpQueue } from '@/background/queue';
import { initBadge, updateBadgeSoon } from '@/background/status';
import { onMessage } from '@/background/messages';
import { tabChanged } from '@/background/scan';
import { autoResendTick, CNL_RESEND_ALARM, prunePasswords, scheduleResend } from '@/background/send';
import { offerButton, offerToOpenTabs } from '@/background/button';
import { checkInbox, INBOX_ALARM, scheduleInbox } from '@/background/inbox';
import { PLUGINS_ALARM, pluginsTick, schedulePlugins } from '@/background/plugins';
import { checkSelfUpdate, SELF_UPDATE_ALARM, SELF_UPDATE_MINUTES } from '@/background/self-update';

// ビルドの時に WXT がこのファイルを読み込む（main の外のコードはビルド中にも動く）ので、
// chrome API を呼ぶ処理とリスナーの登録はすべて main() の中で行う。src/background/ のモジュールも、
// 読み込んだだけでは何もしない（関数が呼ばれた時に動く）。
export default defineBackground({
  type: 'module',
  main,
});

// ---- イベントの登録（service worker が起きるたびに、同期で全部登録する）----
function main(): void {
  globalThis.handleMenuClick = handleMenuClick;

  browser.runtime.onMessage.addListener(onMessage);
  browser.contextMenus.onClicked.addListener((info, tab) => {
    handleMenuClick(info, tab).catch((e: unknown) => console.warn(e));
  });

  const ensureAlarm = () => {
    void browser.alarms.create(PRUNE_ALARM, { periodInMinutes: 60 });
    void browser.alarms.create(SELF_UPDATE_ALARM, { periodInMinutes: SELF_UPDATE_MINUTES });
    scheduleInbox(true).catch((e: unknown) => console.warn(e));
    void schedulePlugins();
    pluginsTick().catch((e: unknown) => console.warn(e));
  };
  // 期限を過ぎた履歴とパスワードを消す
  const prune = () => {
    enqueue(pruneLog);
    prunePasswords().catch((e: unknown) => console.warn(e));
  };
  browser.runtime.onInstalled.addListener(() => {
    ensureAlarm();
    prune();
    createMenu();
    void resumeWatch();
    void scheduleResend(true);
    // 前の版が出したボタンは押しても届かないので、出し直す
    offerToOpenTabs().catch((e: unknown) => console.warn(e));
  });
  browser.runtime.onStartup.addListener(() => {
    ensureAlarm();
    prune();
    void resumeWatch();
    void scheduleResend(true);
  });
  browser.alarms.onAlarm.addListener((a) => {
    if (a.name === PRUNE_ALARM) prune();
    if (a.name === QUEUE_ALARM) void pumpQueue();
    // JD2 待ち：JD2 で落とし終えたものを済みにする
    if (a.name === JD_WATCH_ALARM) watchPending().catch((e: unknown) => console.warn(e));
    // 未送信の自動の送り直し：JD2 が起動していれば送り直す
    if (a.name === CNL_RESEND_ALARM) autoResendTick().catch((e: unknown) => console.warn(e));
    // 受け口に届いたリンクを送る
    if (a.name === INBOX_ALARM) checkInbox().catch((e: unknown) => console.warn(e));
    // JD2 の対応サイトの一覧が古くなっていれば、取り直す
    if (a.name === PLUGINS_ALARM) pluginsTick().catch((e: unknown) => console.warn(e));
    // 拡張機能のフォルダが新しい版に入れ替わっていれば、読み込み直す
    if (a.name === SELF_UPDATE_ALARM) checkSelfUpdate().catch((e: unknown) => console.warn(e));
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.retentionDays) enqueue(pruneLog);
    if (area === 'sync' && changes.openLimit) void pumpQueue();
    if (area === 'sync' && changes.inboxUrl) scheduleInbox(true).catch((e: unknown) => console.warn(e));
    // 自動の送り直しをオンにした・接続先を変えた時は、少しあとに 1 回確かめる
    if (area === 'sync' && (changes.cnlAutoResend || changes.cnlUrl)) scheduleResend(true).catch(() => {});
  });

  browser.tabs.onCreated.addListener(updateBadgeSoon);
  browser.tabs.onRemoved.addListener(updateBadgeSoon);
  browser.tabs.onUpdated.addListener((_tabId, changeInfo) => {
    // パスワード待ちの記録は、ここ（status: 'loading'）では消さない。消すのは content script の loaded・tooMany を受けた時
    if (changeInfo.url || changeInfo.pinned !== undefined || changeInfo.status) updateBadgeSoon();
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && (changes.retry || changes.password)) updateBadgeSoon();
  });
  initBadge();

  // URL が Gofile のコンテンツに変わったら、自動の整理（重複・済み）にかける
  browser.tabs.onUpdated.addListener((_tabId, changeInfo) => {
    const id = changeInfo.url && contentIdFromUrl(changeInfo.url);
    if (id) autoCleanSoon(id);
  });

  // 手動の一括整理：確かめているタブの読み込みが終わった・表示が出た・閉じたのを知らせる
  browser.tabs.onUpdated.addListener((tabId) => tabChanged(tabId));
  browser.tabs.onRemoved.addListener((tabId) => tabChanged(tabId));

  // 対応サイトのページに、送るボタンを出す。許可していないサイトのタブは t.url が見えないので、何もしない
  browser.tabs.onUpdated.addListener((tabId, changeInfo, t) => {
    if ((changeInfo.url || changeInfo.status) && t?.url) offerButton(tabId, t.url).catch((e: unknown) => console.warn(e));
  });
  browser.permissions.onAdded.addListener(() => {
    offerToOpenTabs().catch((e: unknown) => console.warn(e));
  });

  // 待ち行列：タブが閉じた・別のページへ移った（Gofile のタブが減ったかもしれない）時に続きを開く。
  // service worker が起きた時にも、止まる前の続きを開く（ブラウザを起動し直した後の分は一時停止にする）
  browser.tabs.onRemoved.addListener(() => {
    void pumpQueue();
  });
  browser.tabs.onUpdated.addListener((_tabId, changeInfo) => {
    if (changeInfo.url) void pumpQueue();
  });
  void pumpQueue();

  browser.tabs.onRemoved.addListener((tabId) => {
    enqueue(() => forgetRetry(tabId));
    enqueue(() => setPassword(tabId, null));
    enqueue(() => forgetAllowed(tabId));
  });
}
