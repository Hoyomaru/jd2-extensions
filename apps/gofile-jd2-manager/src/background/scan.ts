// ---- 手動一括処理（ポップアップの「今すぐ整理」）----
// 重複と済みを閉じたあと、Gofile タブを 1 つずつ確かめて、不存在のタブを閉じる。
import { browser } from 'wxt/browser';
import { contentIdFromUrl, isLoadingTitle, isNotFoundTitle, isShownTitle, type ProbeResult } from '@/utils/gofile';
import type { CloseReason, Progress, ScanResult } from '@/utils/settings';
import { enqueue, errorText, sleep, within, type Tab, type TabId } from './core';
import { CLOSE_BATCH, closeBatch, closedReason, trackClosures } from './close';
import { dedupe } from './dedupe';
import { closeDone } from './done';

const LOAD_TIMEOUT = 30_000; // ページ読み込み完了を待つ上限
const PROBE_TIMEOUT = 15_000; // 読み込み後、Gofile の表示が出るのを待つ上限
const PROBE_REPLY = 5_000; // 判定を頼んだページが応えるのを待つ上限（凍ったタブや固まったページは、いつまでも応えない）
const LOOK_AGAIN = 500; // 変化の知らせが届かなくても、この間隔で見直す
const PROBES = 20; // 読み込み済みのタブを同時に確かめる数（Gofile へは読みに行かない）
const RELOADS = 3; // 休止中のタブを同時に再読み込みする数
const RELOAD_SPAN = 1_500; // この間に始める再読み込みは RELOADS 枚まで。Too many requests を起こしにくくする

// ---- タブの変化を待つ ----
// 読み込みの終わり・タイトルの変化・閉じたことが届いたら、すぐ次の確認へ進む
const watched = new Map<TabId, () => void>();
// タブの変化の知らせ（リスナーの登録は background.ts）。確かめている最中のタブでなければ何もしない
export const tabChanged = (tabId: TabId): void => watched.get(tabId)?.();

// next：前に待ち終わってから今までに変化があればすぐ、なければ次の変化か LOOK_AGAIN まで待つ
function watchTab(tabId: TabId) {
  let changed = false;
  let wake = () => {};
  watched.set(tabId, () => {
    changed = true;
    wake();
  });
  return {
    async next(): Promise<void> {
      if (!changed) await within(LOOK_AGAIN, new Promise<void>((resolve) => (wake = resolve)));
      changed = false;
    },
    stop: () => watched.delete(tabId),
  };
}

const isSleeping = (t: Tab) => t.discarded || t.status === 'unloaded';
const isLoaded = (t: Tab) => t.status === 'complete' && !t.discarded;

// タブの読み込み完了を end まで待つ。タブが消えたら null。
async function waitLoaded(tabId: TabId, watch: ReturnType<typeof watchTab>, end: number): Promise<Tab | null> {
  for (;;) {
    const t = await browser.tabs.get(tabId).catch(() => null);
    if (!t || isLoaded(t) || Date.now() >= end) return t;
    await watch.next();
  }
}

// 再読み込みは、RELOADS 枚前のものを始めてから RELOAD_SPAN たつのを待って始める
const reloadedAt: number[] = Array(RELOADS).fill(0); // 直前の RELOADS 枚を始める時刻
async function reloadInTurn(tabId: TabId): Promise<void> {
  const at = Math.max(Date.now(), reloadedAt.shift()! + RELOAD_SPAN);
  reloadedAt.push(at);
  await sleep(at - Date.now());
  await browser.tabs.reload(tabId);
}

// 拡張機能を入れる（読み込み直す）前から開いていたタブには content script がないので、
// 判定の処理（entrypoints/probe.ts。ビルドすると probe.js）を毎回タブに入れて、その戻り値を使う。
// 時間内に応えなければ 'silent'
const runProbe = async (tabId: TabId): Promise<ProbeResult | 'silent'> => {
  const asked = browser.scripting.executeScript({ target: { tabId }, files: ['/probe.js'] });
  const res = await within(PROBE_REPLY, asked);
  return res ? ((res[0]?.result as ProbeResult | undefined) ?? null) : 'silent';
};

type CheckResult = CloseReason | 'exists' | 'unchecked';

// 不存在のタブを閉じる。閉じている間に見つかった分は、次にまとめて閉じる（履歴を書く回数を減らす）
const toClose: Tab[] = [];
let closing: Promise<unknown> = Promise.resolve();
async function closeNotFound(tab: Tab): Promise<CheckResult> {
  toClose.push(tab);
  closing = closing
    .then(() => closeBatch(toClose.splice(0, CLOSE_BATCH), 'notFound', (now, still) => now.filter(still)))
    .catch((e: unknown) => console.warn(e));
  await closing;
  return closedReason(tab.id!) ?? 'unchecked'; // 自動処理が先に閉じていたら、その理由
}

// 1タブを確認する。不存在なら、閉じるタブを返す
async function checkTab(tab: Tab): Promise<CheckResult | Tab> {
  const tabId = tab.id!;
  const id = contentIdFromUrl(tab.url);
  // 凍ったタブ（ブラウザがスリープさせたタブ）のページは応えない。中身が出ているのがタイトルで分かれば「ある」とし、
  // 分からなければ、休止中のタブと同じく読み込み直して確かめる
  if (tab.frozen && isShownTitle(tab.title)) return 'exists';
  const reload = needsReload(tab);
  // 確認中にタブが消えた時の扱い。自動処理が閉じたのならその理由、それ以外は確認できなかった扱い
  const gone = (): CheckResult => closedReason(tabId) ?? 'unchecked';
  const watch = watchTab(tabId);
  try {
    if (reload) await reloadInTurn(tabId);
    let t = await waitLoaded(tabId, watch, Date.now() + LOAD_TIMEOUT);
    if (!t) return gone();
    if (!isLoaded(t) || contentIdFromUrl(t.url) !== id) return 'unchecked';

    // Gofile は読み込み完了後に中身を描画するので、不存在表示が出るまで少し待つ。
    // 表示が出なければ「存在する（または判断できない）」として閉じない。
    const justLoaded = reload || tab.status !== 'complete';
    const end = Date.now() + (justLoaded ? PROBE_TIMEOUT : 0);
    let found = await runProbe(tabId);
    while (!found && Date.now() < end) {
      await watch.next();
      t = await waitLoaded(tabId, watch, end);
      if (!t) return gone();
      if (!isLoaded(t) || contentIdFromUrl(t.url) !== id) return 'unchecked';
      found = await runProbe(tabId);
      // タイトルが読み込み中の "Files · Gofile" 以外になったら描画済みとみなす
      if (!isLoadingTitle(t.title) && !isNotFoundTitle(t.title)) break;
    }

    // 応えなければ確認できない。Too many requests も同じ：再読み込みは content script に任せ、休止状態にも戻さない
    if (found === 'silent' || found === 'tooMany') return 'unchecked';
    if (found === 'notFound') return t;
    // 元々休止中で、今見ていないタブは休止状態に戻してメモリを節約する
    if (isSleeping(tab) && !t.active) await browser.tabs.discard(tabId).catch(() => {});
    return 'exists';
  } catch {
    // タブが消えると executeScript などが失敗する
    return gone();
  } finally {
    watch.stop();
  }
}
const needsReload = (tab: Tab) => isSleeping(tab) || tab.frozen;

// 整理の進み具合。ポップアップを開き直しても表示できるよう保持する。二重実行の判定にも使う
let scanState: Progress | null = null;
export const getScanState = (): Progress | null => scanState;

function reportProgress(): void {
  browser.runtime.sendMessage({ type: 'progress', scan: scanState }).catch(() => {});
}

// 整理を始める。整理はタブが多いと数分かかる。応答を長く待たせると service worker が止められることがあるので、
// 終わるのを待たずに返し、結果（失敗時は error）は lastScan に保存する。ポップアップは storage の変化で表示する
export function startScan(): { busy: true } | { started: true } {
  if (scanState) return { busy: true };
  scanAll()
    .catch((e: unknown) => {
      console.warn(e);
      return browser.storage.local.set({ lastScan: { error: errorText(e), at: Date.now() } });
    })
    .catch((e: unknown) => console.warn(e));
  return { started: true };
}

async function scanAll(): Promise<ScanResult> {
  // ここまでは同期で進むので、startScan から呼んだ時点ですぐ「整理中」になり、二重実行を防げる
  const state: Progress = { done: 0, total: 0 };
  scanState = state;
  trackClosures(true);
  reportProgress();
  try {
    // 重複整理だけは自動の重複整理と同時に動かないよう queue に並べる。
    // 各タブの確認は時間がかかるので queue の外で行い、その間も自動処理（再試行・不存在・重複）を止めない
    const duplicates = (await enqueue(() => dedupe())) ?? 0; // enqueue は失敗時に undefined を返す
    // ダウンロード済みは自動処理のスイッチに関係なく閉じる（手動の整理は全部の判定を使う）
    const doneClosed = (await enqueue(() => closeDone())) ?? 0;
    const tabs = (await browser.tabs.query({})).filter((t) => contentIdFromUrl(t.url) && !t.pinned);
    state.total = tabs.length;
    reportProgress();
    // duplicate: 確認中に自動の重複整理が閉じたタブ。sent: 確認中に JD2 へ送って閉じたタブ（整理の結果には入れない）
    const counts: Record<CheckResult, number> = { notFound: 0, duplicate: 0, done: 0, sent: 0, exists: 0, unchecked: 0 };
    const count = (result: CheckResult) => {
      counts[result]++;
      state.done++;
      reportProgress();
    };
    const closings: Promise<void>[] = []; // 閉じ終わるのは待たずに、次のタブを確かめる
    const checkAll = (list: Tab[], concurrency: number) => {
      let i = 0;
      const worker = async () => {
        while (i < list.length) {
          const result = await checkTab(list[i++]!);
          if (typeof result === 'string') count(result);
          else closings.push(closeNotFound(result).then(count));
        }
      };
      return Promise.all(Array.from({ length: concurrency }, worker));
    };
    await Promise.all([
      checkAll(
        tabs.filter((t) => !needsReload(t)),
        PROBES,
      ),
      checkAll(tabs.filter(needsReload), RELOADS),
    ]);
    await Promise.all(closings);
    const result: ScanResult = {
      duplicates: duplicates + counts.duplicate,
      notFound: counts.notFound,
      done: doneClosed + counts.done,
      unchecked: counts.unchecked,
      at: Date.now(),
    };
    await browser.storage.local.set({ lastScan: result });
    return result;
  } finally {
    scanState = null;
    trackClosures(false);
    reportProgress();
  }
}
