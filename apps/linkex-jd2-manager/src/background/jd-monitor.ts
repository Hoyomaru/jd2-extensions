/**
 * JD2 に渡した件の見届け。JD2 のダウンロード一覧を取り込み、完了・失敗・進まない件を反映する。
 */
import { jdLinkState, mayTidy, missingConfirmMs, TIDY_BATCH } from '../shared/jd2-status';
import { keepOnlyKeys } from '../shared/prune';
import { decideDownload, expectedSize, stuckStep, type LastSeen, type StuckWatch } from '../shared/jd-watch';
import { isHeld, type QueueItem } from '../shared/queue';
import { nextRefreshMs, REFRESH_MAX_MS } from '../shared/scheduler';
import { loadSettings } from './settings-store';
import { Jd2ConnectionError } from '../shared/jd2-request';
import { MAX_ATTEMPTS, noteJdDown, runtime } from './engine-runtime';
import { errorText } from '../shared/error-text';
import { discardLinks, forgetFinishedLinks, nudgeLinks, queryLinks, resumeLinks } from './jd2';
import { notify } from './notify';
import { logEvent, logEvents, peekQueue, readEngine, rememberHashes, updateItems } from './store';

/** ダウンロード中の件がどれもこの時間進まなければ、知らせる（JD2が確認を待っている・止められているなど） */
const STALL_NOTICE_MS = 15 * 60_000;

/** 一覧から消えているのに最初に気づいた時刻（JD2のリンクID →） */
const missingSince = new Map<string, number>();
/** 最初に JD2 の一覧を取れた時刻・最後に取れなかった時刻（消えた件をすぐ完了とみなしてよいかを決める） */
let firstListOkAt = 0;
let lastListFailAt = 0;

/** 完了を見届けて、JD2 の一覧から外すのを待っているリンク。Service Worker が止まると忘れるが、その分が一覧に残るだけ */
let toTidy: string[] = [];

/** 進み具合だけの変化は、この間隔より短くは保存しない（画面はJD2から直接取っている） */
const PROGRESS_SAVE_MS = 30_000;
const progressSavedAt = new Map<string, number>();

/**
 * JD2のダウンロード状況を取り込み、完了・失敗を反映する。
 * キュー全体の書き込みは重く、書くたびに画面も描き直されるので、変更はまとめて1回で書く
 */
let refreshing: Promise<void> | null = null;
export function refreshDownloads(): Promise<void> {
  // 見回り（1分ごと）と指示役が同時に取り込むと、同じ失敗を二重に数えかねないので1本にまとめる
  refreshing ??= doRefreshDownloads().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/**
 * ダウンロード中の件がどれも長く進まなければ、処理ログと通知で知らせる（1回だけ）。
 * 見張りの状態は runtime.stall（「開始」で消す）
 */
async function watchStall(loaded: number, active: number): Promise<void> {
  if (active === 0) {
    runtime.stall = null;
    return;
  }
  if (!runtime.stall || loaded > runtime.stall.bytes) {
    runtime.stall = { bytes: loaded, since: Date.now(), noticed: false };
    return;
  }
  runtime.stall.bytes = loaded;
  if (runtime.stall.noticed || Date.now() - runtime.stall.since < STALL_NOTICE_MS) return;
  runtime.stall.noticed = true;
  const minutes = STALL_NOTICE_MS / 60_000;
  await logEvent('warn', `JD2のダウンロードが${minutes}分以上進んでいません（JD2が確認を待っている・止められているなど）`);
  await notify('stalled', 'ダウンロードが進んでいません', `JD2で${minutes}分以上進んでいません。JD2の画面を確認してください`);
}

/** 動いているのに進まないリンクの見張り（JD2のリンクID →） */
const stuckWatch = new Map<string, StuckWatch>();
/**
 * 最後に JD2 の一覧で見た、リンクの受け取り量と速さ（JD2のリンクID →）。
 * 一覧から消えた件が、消える前に受け取り終えていたかを見込むのに使う
 */
const lastSeen = new Map<string, LastSeen>();

/**
 * Service Worker が起き直した後は、最後に見た様子を覚えていない。保存してある進み具合（30秒ごと）で
 * 受け取り終えていたと分かるときだけ使い、分からなければ「確かめられない」にする
 * （保存が古いだけで、本当は受け取り終えていたかもしれないので、足りないとは決めつけない）
 */
function savedProgress(item: QueueItem): LastSeen | undefined {
  const expected = expectedSize(item);
  if (expected === null || (item.completedLength ?? 0) < expected) return undefined;
  return { bytes: item.completedLength ?? 0, speed: 0, at: item.updatedAt, running: false };
}

/**
 * まだ動き出していない件の、速さの見込み（バイト/秒）。速い回線でも遅れないよう、速めに見ておく
 * （見に行くのが早すぎても、次からは実際の速さで決まるか、misses で間が空く）
 */
const ASSUMED_SPEED = 50_000_000;
/** もうすぐ終わる見込みで見に行ったのに、何も終わっていなかった回数（続けて） */
let misses = 0;
/** 最後に取り込みを始めた時刻と、一覧を取るのにかかった時間 */
let lastRefreshAt = 0;
let lastTookMs = 0;

/** 残り left バイトの件が終わるまでの見込み（ミリ秒）。speed が 0 なら、まだ動き出していない */
const finishMs = (left: number, speed: number): number => (Math.max(0, left) / (speed || ASSUMED_SPEED)) * 1000;

/** size バイトの件を JD2 に渡した。すぐ終わる大きさなら、終わる頃に取り込む */
export function refreshWhenDone(size: number | null): void {
  if (size === null) return;
  const ms = nextRefreshMs({ soonestMs: finishMs(size, 0), misses: 0, tookMs: lastTookMs });
  if (ms >= REFRESH_MAX_MS) return;
  misses = 0;
  runtime.refreshAt = Math.min(runtime.refreshAt, Date.now() + ms);
}

/** 次に取り込む時刻を決める。active は、まだ終わっていないリンクの残りと速さ。sawEnd は、終わった件を見つけたか */
function planRefresh(active: { left: number; speed: number }[], sawEnd: boolean, startedAt: number, tookMs: number): void {
  if (sawEnd) misses = 0;
  else if (startedAt - lastRefreshAt < REFRESH_MAX_MS) misses++;
  const next = nextRefreshMs({
    soonestMs: Math.min(...active.map((a) => finishMs(a.left, a.speed))),
    misses,
    // JD2 に切られて呼び直した回は長く見えるので、前の回と比べて短いほうを使う
    tookMs: Math.min(tookMs, lastTookMs),
  });
  lastRefreshAt = startedAt;
  lastTookMs = tookMs;
  // 取り込んでいる間に渡した件があれば（refreshWhenDone）、早いほうに合わせる
  runtime.refreshAt = Math.min(runtime.refreshAt, Date.now() + next);
}

async function doRefreshDownloads(): Promise<void> {
  const startedAt = Date.now();
  runtime.refreshAt = startedAt + REFRESH_MAX_MS;
  const items = (await peekQueue()).filter((i) => i.state === 'downloading' && i.jdId);
  // ダウンロード中に外された件・別の段階に移った件の記録は、もう使わないので捨てる
  const liveJdIds = new Set(items.map((i) => i.jdId!));
  for (const map of [missingSince, stuckWatch, lastSeen]) keepOnlyKeys(map, liveJdIds);
  keepOnlyKeys(progressSavedAt, new Set(items.map((i) => i.id)));
  if (items.length === 0) return;
  let links: Awaited<ReturnType<typeof queryLinks>>;
  try {
    links = await queryLinks(items.map((i) => i.jdId!));
    runtime.jdDownSince = 0;
    firstListOkAt ||= Date.now();
  } catch (e) {
    lastListFailAt = Date.now();
    // JD2に一時的につながらない場合は次回また確認する。つながらないままが長く続いたら、
    // ダウンロード中の件しか残っていなくても（担当が JD2 を呼ばなくても）止めて知らせる。
    // 止まっている間は見回りが1分ごとに呼ぶので、そのたびに知らせないよう数えない
    if (e instanceof Jd2ConnectionError && !(await readEngine()).paused) await noteJdDown(e);
    return;
  }
  const byId = new Map(links.map((l) => [String(l.uuid), l]));
  const stillActive = items.filter((i) => jdLinkState(byId.get(i.jdId!), i.fileSize ?? null) === 'active');
  await watchStall(
    stillActive.reduce((sum, i) => sum + (byId.get(i.jdId!)?.bytesLoaded ?? 0), 0),
    stillActive.length,
  );
  const now = Date.now();
  const tookMs = now - startedAt;
  const confirmMs = missingConfirmMs(now, firstListOkAt, lastListFailAt);
  const patches = new Map<string, Partial<QueueItem>>();
  /** 完了した件の中身（ダウンロード済みとして、まとめて1回で記録する） */
  const downloaded: { hash: string; name: string }[] = [];
  const logs: [Parameters<typeof logEvent>[0], string][] = [];
  // JD2があきらめたリンク。次の周回で新しいURLを発行して渡し直す（保存せずに取る件は保存しない）ので、
  // 落としかけのファイルごとJD2の一覧から消す
  const toDiscard: string[] = [];
  // 動いているのに進まないリンク。止めて動かし直す
  const toNudge: string[] = [];
  /** 今回、完了を見届けたリンク */
  const finished: string[] = [];
  for (const item of items) {
    const jdId = item.jdId!;
    const link = byId.get(jdId);
    let stuck: 'ok' | 'nudge' | 'give-up' = 'ok';
    if (link && jdLinkState(link, item.fileSize ?? null) === 'active') {
      const step = stuckStep(stuckWatch.get(jdId), link, now);
      stuck = step.verdict;
      if (step.next) stuckWatch.set(jdId, step.next);
      else stuckWatch.delete(jdId);
    }
    let missingFor = 0;
    if (link) {
      missingSince.delete(jdId);
    } else {
      const since = missingSince.get(jdId) ?? now;
      missingSince.set(jdId, since);
      missingFor = now - since;
    }
    const decision = decideDownload({
      item,
      link,
      stuck,
      missingFor,
      confirmMs,
      lastSeen: lastSeen.get(jdId) ?? savedProgress(item),
      now,
      progressDue: now - (progressSavedAt.get(item.id) ?? 0) >= PROGRESS_SAVE_MS,
      maxAttempts: MAX_ATTEMPTS,
    });
    if (link) {
      lastSeen.set(jdId, {
        bytes: Math.max(link.bytesLoaded ?? 0, link.finished ? (link.bytesTotal ?? 0) : 0),
        speed: link.speed ?? 0,
        at: now,
        running: Boolean(link.running) || (link.speed ?? 0) > 0,
      });
    }
    if (decision.nudge) toNudge.push(jdId);
    if (decision.discard) toDiscard.push(jdId);
    if (link && decision.patch?.state === 'done' && mayTidy(item.outName)) finished.push(jdId);
    if (decision.remember && item.hash) downloaded.push({ hash: item.hash, name: item.name });
    if (decision.log) logs.push(decision.log);
    if (decision.patch) {
      patches.set(item.id, decision.patch);
      if (decision.progressSaved) progressSavedAt.set(item.id, now);
    }
    // 見届けを終えた件の記録は捨てる
    if (decision.patch?.state) {
      missingSince.delete(jdId);
      lastSeen.delete(jdId);
      stuckWatch.delete(jdId);
    }
  }
  planRefresh(
    stillActive.map((i) => {
      const link = byId.get(i.jdId!)!;
      const total = expectedSize(i) ?? link.bytesTotal ?? Number.POSITIVE_INFINITY;
      return { left: total - (link.bytesLoaded ?? 0), speed: link.speed ?? 0 };
    }),
    [...patches.values()].some((p) => p.state),
    startedAt,
    tookMs,
  );
  await rememberHashes(downloaded);
  // 確認しているあいだに外されたり状態が変わったりした件は書き換えない
  const jdIdOf = new Map(items.map((i) => [i.id, i.jdId]));
  await updateItems(patches, (i) => i.state === 'downloading' && i.jdId === jdIdOf.get(i.id));
  for (const [id, patch] of patches) if (patch.state) progressSavedAt.delete(id);
  await logEvents(logs);
  try {
    await nudgeLinks(toNudge, (await loadSettings()).forceStart);
  } catch (e) {
    await logEvent('warn', `JD2のリンクを動かし直せませんでした: ${errorText(e)}`);
  }
  try {
    await discardLinks(toDiscard);
  } catch (e) {
    await logEvent('warn', `JD2の一覧から外せませんでした: ${errorText(e)}`);
  }
  await tidyFinished(finished);
}

/** JD2 で無効・スキップにされて止まっている件を、まとめて有効に戻す。戻した数を返す */
export async function resumeHeld(): Promise<number> {
  const ids = (await peekQueue()).filter((i) => isHeld(i) && i.jdId).map((i) => i.jdId!);
  // メモが古いことがあるので、今も止まっているものだけにする
  const held = (await queryLinks(ids)).filter((l) => jdLinkState(l, null) === 'held');
  if (held.length === 0) return 0;
  await resumeLinks(held);
  await logEvent('info', `JD2で無効・スキップにされていた ${held.length}件を有効に戻しました`);
  return held.length;
}

/**
 * 完了を書き込み終えたリンクを、まとまったら JD2 の一覧から外す。
 * 書き込む前に外すと、途中で Service Worker が止まったときに、受け取り終える前に消えたように見える
 */
async function tidyFinished(finished: string[]): Promise<void> {
  if (!(await loadSettings()).tidyJdList) {
    toTidy = [];
    return;
  }
  toTidy.push(...finished);
  if (toTidy.length >= TIDY_BATCH) await tidyRest();
}

/** 外すのを待っているリンクを、数がそろっていなくても外す（キューがすべて終わったときにも呼ぶ） */
export async function tidyRest(): Promise<void> {
  if (toTidy.length === 0) return;
  const batch = toTidy;
  toTidy = [];
  try {
    await forgetFinishedLinks(batch);
  } catch (e) {
    await logEvent('warn', `完了した件をJD2の一覧から外せませんでした（一覧に残ります）: ${errorText(e)}`);
  }
}
