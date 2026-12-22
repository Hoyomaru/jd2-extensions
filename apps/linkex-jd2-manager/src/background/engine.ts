/**
 * 全体の指示役。キューから次の件を選んで担当を付け、失敗の数え方と全体の一時停止を決める。
 * 1件ごとの段階の処理は engine-steps.ts、JD2 での完了の見届けは jd-monitor.ts、
 * アカウントの切り替えは account-switch.ts、ストレージの容量は engine-storage.ts、
 * これらで分け合う実行中の状態は engine-runtime.ts にある。
 */
import { formatBytes } from '../shared/files';
import { describeError, errorText, isStorageFull, STORAGE_FULL_TEXT } from '../shared/error-text';
import { isJdAuthFailure, Jd2ConnectionError } from '../shared/jd2-request';
import { FINISHED_STATES, type EngineState, type QueueItem } from '../shared/queue';
import {
  hasWaiting,
  IN_STORAGE_STATES,
  ITEM_TRANSIENT_LIMIT_MS,
  loopWaitMs,
  mayFinish,
  pickStarts,
  requeueBeforeSwitch,
} from '../shared/scheduler';
import {
  accountChangedPatch,
  classifyFailure,
  failOutcome,
  type FailureKind,
  requeueForSwitchPatch,
  transientOutcome,
} from '../shared/item-transitions';
import { loadSettings } from './settings-store';
import {
  api,
  DISK_SPACE_FULL,
  LinkexAccountChangedError,
  LinkexAccountUnknownError,
  LinkexError,
  linkexOkAt,
  LinkexTrafficLimitError,
  LinkexTransientError,
} from './api';
import {
  advanceSwitch,
  currentAccountLabel,
  maybeResume,
  onTrafficExhausted,
  recheckAccounts,
  watchAccounts,
} from './account-switch';
import {
  IDLE_WAIT_MS,
  MAX_ATTEMPTS,
  noteJdDown,
  resetRuntime,
  runtime,
  sleep,
  stopWithNotice,
  TRAFFIC_RECHECK_MS,
} from './engine-runtime';
import { forgetStepRecords, resolveHanding, stepCopy, stepDelete, stepDirect, stepFindCopy, stepSend } from './engine-steps';
import { cleanupLeftovers, largerThanStorage, storageBudget } from './engine-storage';
import { refreshDownloads } from './jd-monitor';
import { pingJd } from './jd2';
import { closeOwnLinkexTab, LinkexLoginError, linkexIdle, takeFrozenReloads } from './linkex-tab';
import { closeFrameIfIdle, refreshFrame } from './linkex-frame';
import { noteTraffic } from './linkex-accounts';
import { notify } from './notify';
import {
  inBackground,
  logEvent,
  nextEngineChange,
  nextQueueChange,
  readEngine,
  readQueue,
  updateIfNotReset,
  updateIfSameStage,
  updateItem,
  updateWith,
  writeEngine,
} from './store';

/** JD2 の完了を取り込む間隔（JD2 の一覧は全件で返ってくるので、毎周は取らない） */
const DOWNLOADS_REFRESH_MS = 3_000;
/** 転送量を調べ直すまでの間（その間は、調べた残りから始めた件のサイズを引いて見込む） */
const TRAFFIC_CACHE_MS = 60_000;
const TRAFFIC_WAIT_MESSAGE = '転送量の上限に達したため待機中';
/** 転送量の上限で URL を断られた件に付けるメモ */
const TRAFFIC_ITEM_NOTE = '転送量の上限待ち';
/** 今のアカウントが分からずに待っている件に付けるメモ */
const ACCOUNT_UNKNOWN_NOTE = 'Linkexのアカウントの確認待ち';
/** 切り替えの前にコピーを消している件のメモ */
const SWITCH_CLEANUP_NOTE = 'アカウント切り替えの前にコピーを削除中';
/** 残ったコピーの片付けの間隔（容量が足りないと言われたら、次に手が空いたときすぐ片付ける） */
const CLEANUP_INTERVAL_MS = 10 * 60_000;
/** 容量が足りないと言われてから、新しい件を始めずに待つ時間 */
const CAPACITY_WAIT_MS = 30_000;
/** 空き容量を調べ直す間隔 */
const BUDGET_REFRESH_MS = 5 * 60_000;
/** JD2 につながらなかった件を、もう一度渡してみるまでの間 */
const JD_RETRY_MS = 5_000;
/** Linkex がこの時間応えないままなら（ネットが切れているなど）、全体を止めて知らせる */
const LINKEX_DOWN_LIMIT_MS = 10 * 60_000;
/** Linkex が一時的に応えなかった件を、もう一度進めてみるまでの間 */
const LINKEX_RETRY_MS = 10_000;

let loopRunning = false;
/** 担当が保存領域のあふれで失敗した（指示役も止めて知らせる） */
let storageFullError: unknown = null;
/** 保存〜削除を進めている件（ID → 担当が終わるまでの Promise） */
const workers = new Map<string, Promise<void>>();

/** キューを処理するループを起動する（すでに動いていれば何もしない） */
export function kick(): void {
  if (loopRunning) return;
  loopRunning = true;
  let failed = false;
  runLoop()
    .catch(async (e) => {
      failed = true;
      // 保存領域があふれたら、状態も書けないので通知だけは出す（1分ごとの見回りで動かし直しても同じなので、知らせて待つ）
      if (isStorageFull(errorText(e))) await notify('storage-full', '保存できないため止まりました', STORAGE_FULL_TEXT);
      // 止められた後なら、止まった理由のほうを残す
      await writeEngine(
        { status: 'crashed', message: `処理が止まりました: ${describeError(errorText(e))}` },
        (cur) => !cur.paused,
      ).catch(() => undefined);
    })
    .finally(() => {
      loopRunning = false;
      // ループが終わる直前に「開始」が押されていたら、ここで動かし直す
      // （失敗で止まったときは、すぐに繰り返さず1分ごとの見回りに任せる。状態を読めなかったときも同じ）
      if (failed) return;
      inBackground(
        '処理の続き',
        readEngine().then((engine) => {
          if (!engine.paused) kick();
        }),
      );
    });
}

export async function start(): Promise<void> {
  // JD2 が起動していないまま始めると、件が進んでから（保存してから取る件は Linkex にコピーを作ってから）
  // 数分後にやっと止まるので、始める前に確かめる
  try {
    await pingJd();
  } catch (e) {
    const reason = errorText(e);
    await writeEngine({ paused: true, status: 'stopped', message: `開始できません: ${reason}` });
    await logEvent('error', `開始できません: ${reason}`);
    throw new Error(reason);
  }
  await writeEngine({ paused: false, status: 'running', message: '開始しました' });
  takeFrozenReloads(); // 前回までの分は数えない
  resetRuntime();
  refreshFrame();
  await logEvent('info', '処理を開始しました');
  kick();
}

export async function pause(): Promise<void> {
  // 処理中の件は、それぞれ区切りのよいところまで進めてから止まる
  await writeEngine({ paused: true, status: 'paused', message: '一時停止中' });
  await logEvent('info', '一時停止しました');
}

/**
 * 全体の指示役。空きがあれば次の件に担当を付けて保存〜削除を並行して進め、
 * JD2の完了を取り込み、全部終わったら知らせる。
 */
async function runLoop(): Promise<void> {
  while (true) {
    if (storageFullError) {
      const e = storageFullError;
      storageFullError = null;
      throw e;
    }
    const engine = await readEngine();
    if (engine.paused) {
      // 動いている担当が区切りのよいところで止まるのを待つ
      await Promise.allSettled(workers.values());
      return;
    }

    const settings = await loadSettings();
    if (Date.now() - runtime.downloadsRefreshedAt >= DOWNLOADS_REFRESH_MS) {
      runtime.downloadsRefreshedAt = Date.now();
      await refreshDownloads();
    }
    // この時刻より後に全体の状態が書かれていたら（「開始」が押されたなど）、終わりにしない
    const decidedAt = Date.now();
    const items = await readQueue();
    const downloading = items.filter((i) => i.state === 'downloading').length;
    const prep = items.filter((i) => IN_STORAGE_STATES.includes(i.state));
    const waiting = items.filter((i) => i.state === 'pending' || i.state === 'retry');
    // 外された件・終わった件・失敗した件の、段階ごとの記録を捨てる（再試行で戻った件は記録をやり直す）
    forgetStepRecords(new Set(items.filter((i) => !FINISHED_STATES.includes(i.state) && i.state !== 'error').map((i) => i.id)));

    if (workers.size === 0 && prep.length === 0 && waiting.length === 0 && downloading === 0) {
      runtime.openShares.clear();
      if (await finish(items, decidedAt)) return;
      continue;
    }
    if (settings.notifyEachShare) await noticeFinishedShares(items);

    // 自分のストレージに残ったコピー（時間切れの後に遅れてできたもの・削除の途中で止まったものなど）を片付ける。
    // Linkex側で処理中の件があると、保存したばかりのコピーを消してしまうので、手が空いているときだけ
    if (
      settings.cleanupLeftovers &&
      workers.size === 0 &&
      prep.length === 0 &&
      Date.now() - runtime.cleanedAt >= CLEANUP_INTERVAL_MS
    ) {
      runtime.cleanedAt = Date.now();
      if (await cleanupLeftovers(items)) runtime.budget = null;
    }

    // 保存中のコピーに使ってよい容量。コピーを置いていないときに調べ直す（置いている間は二重に数えてしまうため）
    if (!runtime.budget || (prep.length === 0 && Date.now() - runtime.budget.at > BUDGET_REFRESH_MS)) {
      runtime.budget = { bytes: await storageBudget(), at: Date.now() };
    }

    const ctx = {
      running: new Set(workers.keys()),
      parallel: Math.max(1, settings.parallelItems),
      budgetBytes: runtime.budget.bytes,
      maxDownloads: settings.maxDownloads,
      // 保存せずに取るときは、先に保存しておくものがない
      prefetch: settings.directDownload ? 0 : Math.max(0, settings.prefetchItems),
    };
    // 手で切り替えられていないかを見る（1分に1回まで）
    if (!runtime.switching) await watchAccounts();
    // アカウントを切り替える準備中なら、Linkex 側で処理中の件が片付きしだい切り替える（切り替えたら一覧を読み直す）
    if (runtime.switching) {
      if (await advanceSwitch(workers.size > 0 || prep.length > 0)) continue;
    } else if (Date.now() < runtime.trafficWaitUntil) {
      // 転送量の上限待ちのあいだ、戻っていそうなほかのアカウントがあれば切り替えて確かめる
      await maybeResume();
    }

    const allowNew = !runtime.switching && Date.now() >= runtime.capacityWaitUntil && Date.now() >= runtime.trafficWaitUntil;
    let picks = pickStarts(items, { ...ctx, allowNew });
    const newPicks = waiting.filter((w) => picks.includes(w.id));
    const newBytes = newPicks.reduce((sum, w) => sum + (w.size ?? 0), 0);
    // 新しい件を始める前に、転送量の残りを確かめる（1分に1回まで。その間は残りから始めた件のサイズを引いて見込む）
    if (newPicks.length > 0 && (await trafficExhausted(newBytes))) {
      // 別のアカウントに切り替えられるなら、切り替えの準備に入る。切り替えられなければ待つ
      if (!(await onTrafficExhausted())) {
        // 待機中に Service Worker が止められると1分ごとの見回りでここに戻ってくるので、
        // ログは待機に入った最初の1回だけ書く
        if (!engine.message.startsWith(TRAFFIC_WAIT_MESSAGE)) {
          await logEvent('warn', '転送量の上限に達したため待機します（5分ごとに確認）');
        }
        runtime.trafficWaitUntil = Date.now() + TRAFFIC_RECHECK_MS;
      }
      picks = pickStarts(items, { ...ctx, allowNew: false });
    }
    for (const id of picks) {
      // 担当が思わぬ理由で失敗しても、全体の指示役は止めない（その件は次の周回で割り当て直す）
      const worker = runWorker(id)
        .catch(async (e) => {
          // 保存領域があふれたら、やり直しても同じなので指示役ごと止める
          if (isStorageFull(errorText(e))) {
            storageFullError ??= e;
            return;
          }
          await logEvent('warn', `処理中に問題が起きたため、やり直します: ${errorText(e)}`).catch(() => undefined);
        })
        .finally(() => workers.delete(id));
      workers.set(id, worker);
    }

    // 周回の途中で止められていたら（ログイン切れ・一時停止など）、止まった理由を上書きしない
    const state = statusMessage(items, downloading, waiting.length, settings.maxDownloads);
    // アカウントが2つ以上あるときは、今どのアカウントで取っているかを添える
    const accountLabel = currentAccountLabel();
    if (accountLabel) state.message = `${state.message}（${accountLabel}）`;
    await writeEngine(state, (cur) => !cur.paused);
    // 担当が1つ終わったら、すぐ次の件を割り当てる。待っているだけなら間隔を延ばし、
    // その間に一時停止・開始・追加・外す（キューの変化）があれば待たずに起きる
    // （担当が動いている間は担当自身が書くたびに起きてしまうので、キューの変化では起きない）
    const waitMs = loopWaitMs({
      working: workers.size,
      downloading,
      now: Date.now(),
      wakeAt: [runtime.trafficWaitUntil, runtime.capacityWaitUntil],
    });
    await Promise.race([
      sleep(waitMs),
      nextEngineChange(),
      ...(workers.size === 0 ? [nextQueueChange()] : []),
      ...workers.values(),
    ]);
  }
}

/** 画面上部に出す今の状況。待っているだけ（新しく進められる件がない）なら waiting */
function statusMessage(
  items: QueueItem[],
  downloading: number,
  waiting: number,
  maxDownloads: number,
): Pick<EngineState, 'status' | 'message'> {
  if (runtime.switching) {
    return { status: 'running', message: `Linkexのアカウントを切り替える準備中（Linkex側で処理中 ${workers.size}件）` };
  }
  if (Date.now() < runtime.trafficWaitUntil && workers.size === 0) return { status: 'waiting', message: trafficWaitMessage() };
  const parts: string[] = [];
  if (workers.size > 0) {
    const first = items.find((i) => workers.has(i.id));
    parts.push(`処理中 ${workers.size}件（${first?.name ?? ''}${workers.size > 1 ? ' ほか' : ''}）`);
  }
  const slotsFull = waiting > 0 && downloading >= maxDownloads;
  if (downloading > 0) parts.push(`ダウンロード中 ${downloading}件${slotsFull ? '（空き待ち）' : ''}`);
  const capacityWait = Date.now() < runtime.capacityWaitUntil;
  if (capacityWait) parts.push('容量の空き待ち');
  if (parts.length === 0) return { status: 'waiting', message: '待機中' };
  // 担当が動いていれば実行中。ダウンロードを見届けているだけで、空きや容量を待っているなら待機中
  const status = workers.size === 0 && (slotsFull || capacityWait) ? 'waiting' : 'running';
  return { status, message: parts.join('・') };
}

/** 共有1つ分が終わったとみなすのは、最後の件がこの時間内に終わったときだけ（待ちの件を外しただけのときは知らせない） */
const SHARE_DONE_RECENT_MS = 5 * 60_000;

/**
 * 前の周回では終わっていない件があった共有のうち、今は全部終わった（完了・省略・失敗）ものを知らせる。
 * キュー全体が終わったときは finish がまとめて知らせるので、ここは他の共有がまだ残っているときだけ
 */
async function noticeFinishedShares(items: QueueItem[]): Promise<void> {
  const open = new Set<string>();
  for (const i of items) if (!FINISHED_STATES.includes(i.state) && i.state !== 'error') open.add(i.shareToken);
  const closed = [...runtime.openShares].filter((t) => !open.has(t));
  runtime.openShares = open;
  for (const token of closed) {
    const mine = items.filter((i) => i.shareToken === token);
    if (mine.length === 0 || Date.now() - mine.reduce((m, i) => Math.max(m, i.updatedAt), 0) > SHARE_DONE_RECENT_MS) continue;
    const done = mine.filter((i) => i.state === 'done');
    const errors = mine.filter((i) => i.state === 'error').length;
    const skipped = mine.filter((i) => i.state === 'skipped').length;
    const bytes = done.reduce((sum, i) => sum + (i.fileSize ?? i.size ?? 0), 0);
    const name = mine[0].shareName || token;
    const detail = [`完了 ${done.length}件（${formatBytes(bytes)}）`];
    if (skipped) detail.push(`省略 ${skipped}件`);
    if (errors) detail.push(`失敗 ${errors}件`);
    await logEvent(errors ? 'warn' : 'info', `共有「${name}」が終わりました: ${detail.join('・')}`);
    await notify(`share:${token}`, `「${name}」が終わりました${errors ? `（失敗 ${errors}件）` : ''}`, detail.join('・'));
  }
}

/**
 * 全部終わったことを書いて知らせる。終わりにしなかったら false（ループを続ける）。
 * 終わりと決めた後に「開始」・一時停止された、または待ちの件が足された（追加・再試行）ときは終わりにしない
 */
async function finish(items: QueueItem[], decidedAt: number): Promise<boolean> {
  let wrote = false;
  await writeEngine({ paused: true, status: 'finished', message: 'すべて終わりました' }, (cur) => {
    wrote = mayFinish(cur, decidedAt);
    return wrote;
  });
  if (!wrote) return false;
  // 終わりを書くまでに足された件は、ここで拾って動かし続ける
  // （書いた後に足された件は、足した側が止まっているのを見て「開始」する）
  if (hasWaiting(await readQueue())) {
    await writeEngine(
      { paused: false, status: 'running', message: '追加された件を続けます' },
      (cur) => cur.paused && cur.status === 'finished',
    );
    return false;
  }
  const frozen = takeFrozenReloads();
  await logEvent(
    'info',
    `キューの処理がすべて終わりました${frozen ? `（凍結されたLinkexのタブを読み込み直した回数 ${frozen}回）` : ''}`,
  );
  const done = items.filter((i) => i.state === 'done').length;
  const errors = items.filter((i) => i.state === 'error').length;
  await notify(
    'finished',
    errors ? `終わりました（失敗 ${errors}件）` : 'すべて終わりました',
    `完了 ${done}件${errors ? `・失敗 ${errors}件。専用ページで再試行できます` : ''}`,
  );
  inBackground('裏のページ・固定タブを閉じる', releaseLinkexPages());
  return true;
}

/**
 * すべて終わったら、Linkex のドライブを開いている裏のページと、自分で開いた固定タブを閉じる
 * （開いたままだと、その分メモリを使い続ける。次に使うときに開き直す）。使っている最中なら閉じない
 */
async function releaseLinkexPages(): Promise<void> {
  if (!linkexIdle()) return;
  const closed: string[] = [];
  if (await closeFrameIfIdle()) closed.push('裏の埋め込みページ');
  if (await closeOwnLinkexTab()) closed.push('固定タブ');
  if (closed.length)
    await logEvent('info', `すべて終わったので、Linkexの${closed.join('と')}を閉じました（次に使うときに開き直します）`);
}

/**
 * 1件の担当。保存せずに取るときは、URL発行・JD2へ渡すところまで。
 * 保存してから取るときは、保存 → コピー探し → URL発行・JD2へ → 完全削除 まで進める。
 * どちらも、その後の完了の見届けは refreshDownloads が受け持つ。
 * 一時停止されたら区切りのよいところで止まる。失敗して待ちに戻ったら、割り当て直しを待つ
 */
async function runWorker(id: string): Promise<void> {
  for (let first = true; ; first = false) {
    if ((await readEngine()).paused) return;
    const item = (await readQueue()).find((i) => i.id === id);
    if (!item) return;
    const waitingState = item.state === 'pending' || item.state === 'retry';
    if (!IN_STORAGE_STATES.includes(item.state) && !(first && waitingState)) return;
    await processItem(item);
  }
}

/**
 * 転送量の上限に達しているか。1件ごとには調べず、調べた残りから始めた件のサイズを引いて見込み、
 * 見込みが尽きたときか、前に調べてから TRAFFIC_CACHE_MS たったときだけ調べ直す
 */
async function trafficExhausted(startBytes: number): Promise<boolean> {
  if (runtime.trafficLeft && Date.now() - runtime.trafficLeft.at < TRAFFIC_CACHE_MS && runtime.trafficLeft.bytes > startBytes) {
    runtime.trafficLeft.bytes -= startBytes;
    return false;
  }
  try {
    const t = await api.traffic();
    inBackground('転送量の記録', noteTraffic(t));
    // 上限なし扱いのアカウント（usedTraffic が負）や、上限が分からないときは尽きない扱い
    const limited = t.usedTraffic >= 0 && t.totalTraffic > 0;
    const left = limited ? t.totalTraffic - t.usedTraffic : Infinity;
    runtime.trafficLeft = { bytes: left - startBytes, at: Date.now() };
    return limited && left <= 0;
  } catch {
    runtime.trafficLeft = null;
    return false;
  }
}

/** 1件を1段階進める。失敗したら再試行待ちかエラーにする */
async function processItem(item: QueueItem): Promise<void> {
  try {
    // 前回 JD2 に渡している最中に止まった件は、渡し直す前に JD2 に入っていないか確かめる
    if (await resolveHanding(item)) return;
    switch (item.state) {
      case 'pending':
      case 'retry':
        if (!(await loadSettings()).directDownload || !(await stepDirect(item))) await stepCopy(item);
        break;
      case 'copying':
        await stepFindCopy(item);
        break;
      case 'copied':
        // アカウントを切り替える前は、コピーを消して待機中に戻す（新しいアカウントで取り直す）
        if (requeueBeforeSwitch(item, runtime.switching)) {
          await updateIfSameStage(item, { state: 'deleting', requeueAfterDelete: true, note: SWITCH_CLEANUP_NOTE });
          return;
        }
        // 転送量の上限待ちのあいだは URL を発行しない（断られるだけなので、コピーは置いたまま待つ）
        if (Date.now() < runtime.trafficWaitUntil) {
          if (item.note !== TRAFFIC_ITEM_NOTE) await updateItem(item.id, { note: TRAFFIC_ITEM_NOTE });
          await sleep(IDLE_WAIT_MS);
          return;
        }
        await stepSend(item);
        break;
      case 'deleting':
        await stepDelete(item);
        break;
    }
    // 一段階進めたので、この件の一時的な失敗の続きは忘れる
    if (item.transientSince) await updateItem(item.id, { transientSince: undefined });
  } catch (e) {
    const action = classifyFailure(failureKind(e), item, runtime.switching?.reason === 'traffic');
    switch (action.kind) {
      case 'diskFull':
        return onDiskFull(item);
      case 'jdDown':
        return onJdDown(item, e as Jd2ConnectionError);
      case 'transient':
        return onTransient(item, e);
      case 'trafficLimit':
        return onTrafficLimit(item);
      case 'stop':
        // ログイン切れやJD2側の問題は件ごとの失敗に数えず、全体を止めて知らせる
        return stopWithNotice(errorText(e));
      case 'accountChanged':
        return onAccountChanged(item);
      case 'accountUnknown':
        return onAccountUnknown(item, e);
      case 'requeueForSwitch':
        return requeueForSwitch(item, e);
      case 'fail':
        return fail(item, errorText(e));
    }
  }
}

/** 段階の失敗を、扱いを決めるための種類にする（決まりは shared/item-transitions.ts の classifyFailure） */
function failureKind(e: unknown): FailureKind {
  if (e instanceof LinkexError && e.code === DISK_SPACE_FULL) return 'diskFull';
  if (e instanceof Jd2ConnectionError) return 'jdDown';
  if (e instanceof LinkexTransientError) return 'transient';
  if (e instanceof LinkexTrafficLimitError) return 'trafficLimit';
  if (e instanceof LinkexAccountChangedError) return 'accountChanged';
  if (e instanceof LinkexAccountUnknownError) return 'accountUnknown';
  if (e instanceof LinkexLoginError || isJdAuthFailure(e)) return 'stop';
  return 'other';
}

/**
 * Linkex の容量が足りないと言われた。容量の確認は毎回はせず、足りないと言われたときだけ行う。
 * 容量の上限そのものより大きいファイルは、待っても保存できないので失敗にする
 */
async function onDiskFull(item: QueueItem): Promise<void> {
  if (await largerThanStorage(item)) {
    await updateIfNotReset(item, {
      state: 'error',
      error: `ファイルが容量の上限より大きいため保存できません（${formatBytes(item.size)}）`,
    });
    await logEvent('error', `容量の上限より大きいため保存できません: ${item.name}`);
    return;
  }
  // しばらく新しい件を始めず、空き容量を調べ直してから続ける
  await updateIfNotReset(item, { state: 'pending', note: '容量の空き待ち' });
  await logEvent('warn', `容量が足りないため待機: ${item.name}`);
  runtime.capacityWaitUntil = Date.now() + CAPACITY_WAIT_MS;
  runtime.budget = null;
  runtime.cleanedAt = 0;
}

/** JD2 につながらない。しばらくは件をそのままにして待つ（長く続いたら全体を止めて知らせる） */
async function onJdDown(item: QueueItem, e: Jd2ConnectionError): Promise<void> {
  if (await noteJdDown(e)) return;
  await updateItem(item.id, { note: 'JD2の応答待ち' });
  await sleep(JD_RETRY_MS);
}

/** Linkex が一時的に応えない。決まりは shared/item-transitions.ts の transientOutcome */
async function onTransient(item: QueueItem, e: unknown): Promise<void> {
  const outcome = transientOutcome({
    itemSince: item.transientSince,
    now: Date.now(),
    linkexOkAt: linkexOkAt(),
    downSince: runtime.linkexDownSince,
    downLimitMs: LINKEX_DOWN_LIMIT_MS,
  });
  switch (outcome.kind) {
    case 'giveUp':
      await updateItem(item.id, { transientSince: undefined });
      await fail(item, `${errorText(e)}（この件だけ${ITEM_TRANSIENT_LIMIT_MS / 60_000}分以上続いたため）`);
      return;
    case 'stopAll':
      runtime.linkexDownSince = 0;
      await stopWithNotice(
        `Linkexが${LINKEX_DOWN_LIMIT_MS / 60_000}分以上応答しません。ネットの接続を確かめてから「開始」を押してください`,
      );
      return;
    case 'wait':
      runtime.linkexDownSince = outcome.downSince;
      if (outcome.startedDown) await logEvent('warn', `${errorText(e)}（しばらく待って続けます）`);
      await updateItem(item.id, { note: 'Linkexの応答待ち', transientSince: outcome.since });
      await sleep(LINKEX_RETRY_MS);
  }
}

/** 転送量の上限で URL が出ない */
async function onTrafficLimit(item: QueueItem): Promise<void> {
  // 別のアカウントに切り替えられるなら、切り替えの準備に入る（この件は次の周回で片付けるか、新しいアカウントで取る）
  if (await onTrafficExhausted()) {
    await updateItem(item.id, { note: 'アカウントの切り替え待ち' });
    return;
  }
  // 件ごとの失敗には数えず、新しい件を始めずに待つ（保存済みのコピーは消さずに置いておく）。
  // 待っている間に、ほかの件が同じ理由で断られてもログは1回だけ
  if (Date.now() >= runtime.trafficWaitUntil) {
    await logEvent(
      'warn',
      `転送量の上限に達したため、LinkexがURLを出しません。転送量が戻るまで待機します（5分ごとに確認）: ${item.name}`,
    );
  }
  runtime.trafficWaitUntil = Date.now() + TRAFFIC_RECHECK_MS;
  runtime.trafficLeft = null;
  await updateItem(item.id, { note: TRAFFIC_ITEM_NOTE });
}

/**
 * 頼んだときのアカウントから切り替わっていた。新しいアカウントで取り直す（失敗には数えない）。
 * 次の周回で一覧を読み直し、ほかの件の片付けと埋め込みの読み込み直しもすぐに行う
 */
async function onAccountChanged(item: QueueItem): Promise<void> {
  recheckAccounts();
  if (await updateWith(item.id, (current) => accountChangedPatch(item, current))) {
    await logEvent('warn', `Linkexのアカウントが切り替わったため、新しいアカウントで取り直します: ${item.name}`);
  }
  await sleep(ACCOUNT_CHANGED_WAIT_MS);
}

/**
 * 今のアカウントが分からない。件をそのままにして待ち、確かめ直す。
 * 長く続いたら件の失敗に数える（数えないと、いつまでも終わらない）
 */
async function onAccountUnknown(item: QueueItem, e: unknown): Promise<void> {
  const now = Date.now();
  const since = item.transientSince ?? now;
  if (now - since >= ITEM_TRANSIENT_LIMIT_MS) {
    await updateItem(item.id, { transientSince: undefined });
    await fail(item, `${errorText(e)}（${ITEM_TRANSIENT_LIMIT_MS / 60_000}分以上続いたため）`);
    return;
  }
  if (item.note !== ACCOUNT_UNKNOWN_NOTE) await logEvent('warn', `${errorText(e)}: ${item.name}`);
  await updateItem(item.id, { note: ACCOUNT_UNKNOWN_NOTE, transientSince: since });
  await sleep(LINKEX_RETRY_MS);
}

/** 切り替える前にコピーが見つからなかった。新しいアカウントで取り直す（前のアカウントにコピーが残ることがある） */
async function requeueForSwitch(item: QueueItem, e: unknown): Promise<void> {
  if (!(await updateIfNotReset(item, requeueForSwitchPatch()))) return;
  await logEvent(
    'warn',
    `アカウントを切り替える前に、保存したコピーが見つかりませんでした（前のアカウントに残る場合があります）: ${item.name} — ${errorText(e)}`,
  );
}

/** JD2 に渡した後のコピー削除を、何回まで試すか（ダウンロードの再試行回数とは別に数える） */
const MAX_DELETE_ATTEMPTS = 5;

/** 件ごとに数える失敗。書き換えの決まりは shared/item-transitions.ts の failOutcome */
async function fail(item: QueueItem, message: string): Promise<void> {
  const outcome = failOutcome(item, message, MAX_ATTEMPTS, MAX_DELETE_ATTEMPTS);
  // 段階の途中で切り替えの片付けに戻された・外された件は、片付けの結果を上書きしない（失敗にも数えない）
  if (!(await updateIfNotReset(item, outcome.patch))) return;
  await logEvent(outcome.level, outcome.log);
  if (outcome.pause) await sleep(2_000);
}

/** 上限待ちの表示。全部のアカウントが尽きているときは、次に再開を試す時刻とアカウントを添える */
function trafficWaitMessage(): string {
  const hint = runtime.resumeHint;
  if (!hint || hint.at <= Date.now()) return TRAFFIC_WAIT_MESSAGE;
  const d = new Date(hint.at);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = `${sameDay ? '' : `${d.getMonth() + 1}/${d.getDate()} `}${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${TRAFFIC_WAIT_MESSAGE}（${time}ごろに ${hint.name} で再開）`;
}

/** アカウントの切り替わりに気づいた件が、次に進む前に待つ時間（すぐ同じ失敗を繰り返さないため） */
const ACCOUNT_CHANGED_WAIT_MS = 2_000;
