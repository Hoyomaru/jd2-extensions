/**
 * 1件の段階が失敗したときの扱い。種類を見分け、待つ・取り直す・件の失敗に数える・全体を止めるのどれかにする。
 * 見分けた後の決まりは shared/item-transitions.ts の純粋な関数にあり、ここではそれを書き込んで待つ
 */
import { errorText } from '../shared/error-text';
import { formatBytes } from '../shared/files';
import {
  accountChangedPatch,
  classifyFailure,
  failOutcome,
  type FailureKind,
  listingOutcome,
  requeueForSwitchPatch,
  transientOutcome,
} from '../shared/item-transitions';
import { isJdAuthFailure, Jd2ConnectionError } from '../shared/jd2-request';
import type { QueueItem } from '../shared/queue';
import { ITEM_TRANSIENT_LIMIT_MS } from '../shared/scheduler';
import { onTrafficExhausted, recheckAccounts } from './account-switch';
import {
  DISK_SPACE_FULL,
  LinkexAccountChangedError,
  LinkexAccountUnknownError,
  LinkexError,
  LinkexListingError,
  linkexOkAt,
  LinkexTrafficLimitError,
  LinkexTransientError,
} from './api';
import { MAX_ATTEMPTS, noteJdDown, runtime, sleep, stopWithNotice, TRAFFIC_RECHECK_MS } from './engine-runtime';
import { largerThanStorage } from './engine-storage';
import { LinkexLoginError } from './linkex-tab';
import { logEvent, updateIfNotReset, updateItem, updateWith } from './store';

/** 転送量の上限で URL を断られた件に付けるメモ */
export const TRAFFIC_ITEM_NOTE = '転送量の上限待ち';
/** 今のアカウントが分からずに待っている件に付けるメモ */
const ACCOUNT_UNKNOWN_NOTE = 'Linkexのアカウントの確認待ち';
/** 自分のファイルの一覧が取れずに待っている件に付けるメモ */
const LISTING_NOTE = 'Linkexの一覧の取得待ち';
/** 容量が足りないと言われてから、新しい件を始めずに待つ時間 */
const CAPACITY_WAIT_MS = 30_000;
/** JD2 につながらなかった件を、もう一度渡してみるまでの間 */
const JD_RETRY_MS = 5_000;
/** Linkex がこの時間応えないままなら（ネットが切れているなど）、全体を止めて知らせる */
const LINKEX_DOWN_LIMIT_MS = 10 * 60_000;
/** Linkex が一時的に応えなかった件を、もう一度進めてみるまでの間 */
const LINKEX_RETRY_MS = 10_000;
/** 自分のファイルの一覧がこの時間取れないままなら、全体を止めて知らせる */
const LISTING_DOWN_LIMIT_MS = 2 * 60_000;
/** アカウントの切り替わりに気づいた件が、次に進む前に待つ時間（すぐ同じ失敗を繰り返さないため） */
const ACCOUNT_CHANGED_WAIT_MS = 2_000;
/** JD2 に渡した後のコピー削除を、何回まで試すか（ダウンロードの再試行回数とは別に数える） */
const MAX_DELETE_ATTEMPTS = 5;

/** 段階を進めていて起きた失敗を、種類ごとに扱う */
export async function handleFailure(item: QueueItem, e: unknown): Promise<void> {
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
    case 'listing':
      return onListingFailed(item, e);
    case 'requeueForSwitch':
      return requeueForSwitch(item, e);
    case 'fail':
      return fail(item, errorText(e));
  }
}

/** 段階の失敗を、扱いを決めるための種類にする（決まりは shared/item-transitions.ts の classifyFailure） */
function failureKind(e: unknown): FailureKind {
  if (e instanceof LinkexError && e.code === DISK_SPACE_FULL) return 'diskFull';
  if (e instanceof Jd2ConnectionError) return 'jdDown';
  if (e instanceof LinkexListingError) return 'listing';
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

/**
 * 自分のファイルの一覧が取れない。件の失敗に数えると、待っている件が次々に「エラー」になるので、
 * 件はそのままにして待ち、続くようなら全体を止める
 */
async function onListingFailed(item: QueueItem, e: unknown): Promise<void> {
  const { stop, started, down } = listingOutcome(runtime.listingDown, Date.now(), LISTING_DOWN_LIMIT_MS);
  runtime.listingDown = stop ? null : down;
  if (stop) {
    await stopWithNotice(
      `Linkexの自分のファイルの一覧を${LISTING_DOWN_LIMIT_MS / 60_000}分以上取れません（${errorText(e)}）。拡張機能の一覧でこの拡張機能を再読み込みしてから「開始」を押してください`,
    );
    return;
  }
  if (started) await logEvent('warn', `Linkexの自分のファイルの一覧を取れません。しばらく待って続けます: ${errorText(e)}`);
  await updateItem(item.id, { note: LISTING_NOTE });
  await sleep(LINKEX_RETRY_MS);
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

/** 件ごとに数える失敗。書き換えの決まりは shared/item-transitions.ts の failOutcome */
async function fail(item: QueueItem, message: string): Promise<void> {
  const outcome = failOutcome(item, message, MAX_ATTEMPTS, MAX_DELETE_ATTEMPTS);
  // 段階の途中で切り替えの片付けに戻された・外された件は、片付けの結果を上書きしない（失敗にも数えない）
  if (!(await updateIfNotReset(item, outcome.patch))) return;
  await logEvent(outcome.level, outcome.log);
  if (outcome.pause) await sleep(2_000);
}
