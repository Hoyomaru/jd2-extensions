/**
 * 全体の指示役。キューから次の件を選んで担当を付け、全体の開始・一時停止・終わりを決める。
 * 1件ごとの段階の処理は engine-steps.ts、JD2 での完了の見届けは jd-monitor.ts、
 * 失敗したときの扱いは engine-failures.ts、画面に出す状況の文は engine-status.ts、
 * アカウントの切り替えは account-switch.ts、ストレージの容量は engine-storage.ts、
 * これらで分け合う実行中の状態は engine-runtime.ts にある。
 */
import { describeError, errorText, isStorageFull, STORAGE_FULL_TEXT } from '../shared/error-text';
import { Jd2ConnectionError } from '../shared/jd2-request';
import { type EngineState, FINISHED_STATES, isHeld, type QueueItem } from '../shared/queue';
import {
  hasJdRoom,
  hasWaiting,
  IN_STORAGE_STATES,
  loopWaitMs,
  mayFinish,
  mayHandExtra,
  pickStarts,
  requeueBeforeSwitch,
  totalBytes,
} from '../shared/scheduler';
import { loadSettings } from './settings-store';
import { api } from './api';
import { advanceSwitch, currentAccountLabel, maybeResume, onTrafficExhausted, watchAccounts } from './account-switch';
import { clearFinishedShares } from './clear-shares';
import { handleFailure, TRAFFIC_ITEM_NOTE } from './engine-failures';
import { IDLE_WAIT_MS, resetRuntime, runtime, sleep, TRAFFIC_RECHECK_MS } from './engine-runtime';
import { forgetStepRecords, resolveHanding, stepCopy, stepDelete, stepDirect, stepFindCopy, stepSend } from './engine-steps';
import { noticeFinishedShares, noticeHeld, statusMessage, TRAFFIC_WAIT_MESSAGE } from './engine-status';
import { cleanupLeftovers, storageBudget } from './engine-storage';
import { refreshDownloads, tidyRest } from './jd-monitor';
import { pingJd } from './jd2';
import { closeOwnLinkexTab, linkexIdle, takeFrozenReloads } from './linkex-tab';
import { closeFrameIfIdle, refreshFrame } from './linkex-frame';
import { linkexUnusedMs } from './linkex-used';
import { noteTraffic } from './linkex-accounts';
import { notify } from './notify';
import {
  inBackground,
  logEvent,
  nextEngineChange,
  nextQueueChange,
  peekQueue,
  readEngine,
  readItem,
  updateIfSameStage,
  updateItem,
  writeEngine,
} from './store';

/** 転送量を調べ直すまでの間（その間は、調べた残りから始めた件のサイズを引いて見込む） */
const TRAFFIC_CACHE_MS = 60_000;
/** 切り替えの前にコピーを消している件のメモ */
const SWITCH_CLEANUP_NOTE = 'アカウント切り替えの前にコピーを削除中';
/** 残ったコピーの片付けの間隔（容量が足りないと言われたら、次に手が空いたときすぐ片付ける） */
const CLEANUP_INTERVAL_MS = 10 * 60_000;
/** 止まっている間、Linkex のページをこの時間使っていなければ閉じる */
const UNUSED_PAGES_MS = 5 * 60_000;
/** 空き容量を調べ直す間隔 */
const BUDGET_REFRESH_MS = 5 * 60_000;

let loopRunning = false;
/** 担当が保存領域のあふれで失敗した（指示役も止めて知らせる） */
let storageFullError: unknown = null;
/** 保存〜削除を進めている件（ID → 担当が終わるまでの Promise） */
const workers = new Map<string, Promise<void>>();

/** キューを処理しているか（一時停止の後、担当が区切りまで進めている間も含む） */
export async function engineActive(): Promise<boolean> {
  return loopRunning || !(await readEngine()).paused;
}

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

/**
 * 処理を始める。もう動いていれば、続きを拾わせるだけにする（始め直すと、転送量の上限待ちなどの状態を捨て、
 * 裏の埋め込みページも作り直してしまう。JD2 が一時的に応えないだけで、処理全体を止めてしまうこともある）。
 * auto は、見張りの新着による自動の開始。JD2 が起動していなければ、つながったときに始める
 */
export async function start({ auto = false } = {}): Promise<void> {
  const engine = await readEngine();
  if (!engine.paused && engine.status !== 'crashed') return kick();
  // JD2 が起動していないまま始めると、件が進んでから（保存してから取る件は Linkex にコピーを作ってから）
  // 数分後にやっと止まるので、始める前に確かめる
  try {
    await pingJd();
  } catch (e) {
    const reason = errorText(e);
    const waitJd = auto && e instanceof Jd2ConnectionError && (await loadSettings()).autoResumeJd;
    const message = `開始できません: ${reason}${waitJd ? '。JD2につながったら、自動で開始します' : ''}`;
    await writeEngine({ paused: true, status: 'stopped', message, ...(waitJd ? { waitingFor: 'jd' as const } : {}) });
    await logEvent('error', `開始できません: ${reason}`);
    throw new Error(reason);
  }
  await begin('処理を開始しました');
}

/**
 * JD2 につながらなくなって止まっていたら、つながったときに自動で再開する（1分ごとの見回りから呼ぶ）。
 * 利用者が一時停止したとき・ほかの理由（ログイン切れなど）で止まったときは、勝手に始めない
 */
export async function resumeAfterJdDown(): Promise<void> {
  const stopped = (engine: EngineState) => engine.paused && engine.status === 'stopped' && engine.waitingFor === 'jd';
  if (!stopped(await readEngine()) || !(await loadSettings()).autoResumeJd) return;
  try {
    await pingJd();
  } catch {
    return; // まだつながらない。次の見回りでまた確かめる
  }
  // 確かめている間に「開始」などで変わっていたら、そのままにする
  if (!stopped(await readEngine())) return;
  await begin('JD2につながったので、処理を再開しました');
  await notify('stopped', '処理を再開しました', 'JD2につながったので、続きから再開しました');
}

/** 動かし始める（JD2 につながることを確かめてから呼ぶ） */
async function begin(log: string): Promise<void> {
  await writeEngine({ paused: false, status: 'running', message: '開始しました', waitingFor: undefined });
  takeFrozenReloads(); // 前回までの分は数えない
  resetRuntime();
  refreshFrame();
  await logEvent('info', log);
  kick();
}

export async function pause(): Promise<void> {
  // 処理中の件は、それぞれ区切りのよいところまで進めてから止まる
  await writeEngine({ paused: true, status: 'paused', message: '一時停止中', waitingFor: undefined });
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
    const changed = nextEngineChange();
    const woken = new Promise<void>((resolve) => {
      runtime.wake = resolve;
    });
    const engine = await readEngine();
    if (engine.paused) {
      if (workers.size === 0) return;
      // 動いている担当が区切りのよいところで止まるのを待つ。待っている間に「開始」されたら、すぐ周回に戻る
      // （担当は止まらずに続きを進めるので、終わるのを待つと、JD2 の完了を取り込めず空きを待ち続けることがある）
      await Promise.race([Promise.allSettled(workers.values()), changed]);
      continue;
    }

    const settings = await loadSettings();
    const refreshed = Date.now() >= runtime.refreshAt;
    if (refreshed) await refreshDownloads();
    // この時刻より後に全体の状態が書かれていたら（「開始」が押されたなど）、終わりにしない
    const decidedAt = Date.now();
    const items = await peekQueue();
    // まだ終わっていない件。終わった件が何万件も残っていることがあるので、周回ごとに何度も見る所ではこちらを使う
    const live = items.filter((i) => !FINISHED_STATES.includes(i.state) && i.state !== 'error');
    const downloading = live.filter((i) => i.state === 'downloading').length;
    const prep = live.filter((i) => IN_STORAGE_STATES.includes(i.state));
    const waiting = live.filter((i) => i.state === 'pending' || i.state === 'retry');
    // 外された件・終わった件・失敗した件の、段階ごとの記録を捨てる（再試行で戻った件は記録をやり直す）
    forgetStepRecords(new Set(live.map((i) => i.id)));

    if (workers.size === 0 && prep.length === 0 && waiting.length === 0 && downloading === 0) {
      runtime.openShares.clear();
      if (await finish(items, decidedAt)) return;
      continue;
    }
    if (settings.notifyEachShare) await noticeFinishedShares(items);
    await noticeHeld(live);
    // 共有ごとの知らせを出した後で外す（先に外すと、終わったことに気づけない）
    if (refreshed) await clearFinishedShares(items);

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
      linkexDone: [...runtime.sending.values()].filter((s) => s.linkexDone).length,
      parallel: Math.max(1, settings.parallelItems),
      budgetBytes: runtime.budget.bytes,
      maxDownloads: settings.maxDownloads,
      extraSmall: mayHandExtra(settings),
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
    let picks = pickStarts(live, { ...ctx, allowNew });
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
      picks = pickStarts(live, { ...ctx, allowNew: false });
    }
    // この周回で切り替えの準備に入り、Linkex 側で処理中の件もなければ、待たずに次の周回で切り替える
    // （担当がいないので、待つと LOOP_IDLE_MS の間なにも起きない）
    if (runtime.switching && workers.size === 0 && prep.length === 0) continue;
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
    const inJd = live.filter((i) => i.state === 'downloading' && !isHeld(i));
    const handed = { items: inJd.length, bytes: totalBytes(inJd) };
    const jdFull = waiting.length > 0 && !hasJdRoom(handed, waiting[0].size, settings.maxDownloads, ctx.extraSmall);
    const state = statusMessage(live, inJd.length, jdFull, workers);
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
      refreshAt: runtime.refreshAt,
      wakeAt: [runtime.trafficWaitUntil, runtime.capacityWaitUntil],
    });
    await Promise.race([
      sleep(waitMs),
      nextEngineChange(),
      ...(workers.size === 0 ? [nextQueueChange()] : []),
      woken,
      ...workers.values(),
    ]);
  }
}

/**
 * 全部終わったことを書いて知らせる。終わりにしなかったら false（ループを続ける）。
 * 終わりと決めた後に「開始」・一時停止された、または待ちの件が足された（追加・再試行）ときは終わりにしない
 */
async function finish(items: readonly QueueItem[], decidedAt: number): Promise<boolean> {
  let wrote = false;
  await writeEngine({ paused: true, status: 'finished', message: 'すべて終わりました' }, (cur) => {
    wrote = mayFinish(cur, decidedAt);
    return wrote;
  });
  if (!wrote) return false;
  // 終わりを書くまでに足された件は、ここで拾って動かし続ける
  // （書いた後に足された件は、足した側が止まっているのを見て「開始」する）
  if (hasWaiting(await peekQueue())) {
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
  const done = items.filter((i) => i.state === 'done').length + runtime.clearedDone;
  const errors = items.filter((i) => i.state === 'error').length;
  // 失敗があるときは、押すと失敗の一覧を開く（notify.ts）
  await notify(
    errors ? 'finished-error' : 'finished',
    errors ? `終わりました（失敗 ${errors}件）` : 'すべて終わりました',
    `完了 ${done}件${errors ? `・失敗 ${errors}件。専用ページで再試行できます` : ''}`,
  );
  inBackground('完了した件をJD2の一覧から外す', tidyRest());
  inBackground('終わった共有を一覧から外す', clearFinishedShares(items));
  inBackground('裏のページ・固定タブを閉じる', releaseLinkexPages('すべて終わったので'));
  return true;
}

/**
 * 一時停止・終わった後などで止まっている間、しばらく使っていなければ Linkex のページを閉じる（1分ごとの見回りから呼ぶ）
 */
export async function closeUnusedPages(): Promise<void> {
  if (!(await readEngine()).paused || workers.size > 0) return;
  if ((await linkexUnusedMs()) >= UNUSED_PAGES_MS) await releaseLinkexPages('しばらく使っていないので');
}

/**
 * Linkex のドライブを開いている裏のページと、自分で開いた固定タブを閉じる
 * （開いたままだと、その分メモリを使い続ける。次に使うときに開き直す）。使っている最中なら閉じない
 */
async function releaseLinkexPages(why: string): Promise<void> {
  if (!linkexIdle()) return;
  const closed: string[] = [];
  if (await closeFrameIfIdle()) closed.push('裏の埋め込みページ');
  if (await closeOwnLinkexTab()) closed.push('固定タブ');
  if (closed.length) await logEvent('info', `${why}、Linkexの${closed.join('と')}を閉じました（次に使うときに開き直します）`);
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
    const item = await readItem(id);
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
    await handleFailure(item, e);
  }
}
