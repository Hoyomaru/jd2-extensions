/**
 * 処理中の、Linkex のアカウントの切り替え。
 * - 転送量が尽きたら、Linkex 側で処理中の件が片付くのを待って、別のアカウントに切り替える
 * - 利用者が Web版で切り替えたことに気づき、そのアカウントで続ける
 * どのアカウントを選ぶかは shared/accounts.ts、読み取りと書き換えは linkex-accounts.ts
 */
import { nextResume, pickNextAccount, RECHECK_MS } from '../shared/accounts';
import { IN_STORAGE_STATES, resetAfterSwitch } from '../shared/scheduler';
import { runtime, TRAFFIC_RECHECK_MS } from './engine-runtime';
import {
  accountName,
  forgetAccounts,
  loadRecords,
  noteExhausted,
  readAccounts,
  switchAccount,
  updateRecord,
} from './linkex-accounts';
import { refreshFrame } from './linkex-frame';
import { loadSettings } from './settings-store';
import { logEvent, mutateQueue } from './store';

/** アカウントを切り替える前に、Linkex 側で処理中の件が片付くのを待つ上限 */
const SWITCH_PREP_LIMIT_MS = 10 * 60_000;
/** 全部のアカウントが尽きているとき、再開を試せるかを見る間隔 */
const RESUME_CHECK_MS = 60_000;
/** アカウントの一覧を見る間隔（手で切り替えられていないか） */
const ACCOUNTS_WATCH_MS = 60_000;

let accountsWatchedAt = 0;
/** 状況の文に添える今のアカウント名（アカウントが1つなら null） */
let accountLabel: string | null = null;
/** 拡張機能が知っている今のアカウント（ほかで切り替えられたことに気づくため） */
let knownUid: string | null = null;

/** 状況の文に添える今のアカウント名（アカウントが1つなら null） */
export const currentAccountLabel = (): string | null => accountLabel;

/** 覚えた一覧を捨て、次の周回ですぐに見直す（頼みの途中で切り替わりに気づいたとき） */
export function recheckAccounts(): void {
  forgetAccounts();
  accountsWatchedAt = 0;
}

/**
 * 今のアカウントの転送量が尽きた。尽きたことを記録し、別のアカウントに切り替えられるなら切り替えの準備に入る。
 * 準備に入った（または入っている）なら true、切り替えられないなら false（今までどおり待つ）
 */
export async function onTrafficExhausted(): Promise<boolean> {
  const now = Date.now();
  const s = await readAccounts();
  await noteExhausted(s, now);
  if (runtime.switching?.reason === 'traffic') return true;
  const settings = await loadSettings();
  if (!settings.switchAccounts || !s) return false;
  const to = pickNextAccount(s, await loadRecords(), settings.accountsDisabled, now);
  if (!to) return false;
  runtime.switching = { reason: 'traffic', since: now, to };
  await logEvent(
    'warn',
    `${accountName(s, s.currentUid)} の転送量が尽きたため、Linkex側で処理中の件を片付けてから ${accountName(s, to)} に切り替えます`,
  );
  return true;
}

/**
 * 切り替えの準備を進める。Linkex 側で処理中の件が片付いたら（待ちの上限を過ぎても）切り替える。
 * busy は、担当が動いているか、Linkex 側で処理中の件があるか。切り替えを試したら true
 */
export async function advanceSwitch(busy: boolean): Promise<boolean> {
  const sw = runtime.switching;
  if (!sw) return false;
  if (busy && Date.now() - sw.since < SWITCH_PREP_LIMIT_MS) return false;
  await finishSwitch(sw);
  return true;
}

/** アカウントを切り替え、転送量や容量の見込みを捨てて続ける */
async function finishSwitch(sw: NonNullable<typeof runtime.switching>): Promise<void> {
  const now = Date.now();
  await releaseOldCopies('切り替えの前に片付けが終わらなかった');

  const before = await readAccounts();
  const res = await switchAccount(sw.to);
  runtime.switching = null;
  if (!res.ok) {
    await logEvent('warn', `Linkexのアカウントを ${accountName(before, sw.to)} に切り替えられませんでした: ${res.error}`);
    // しばらくはこのアカウントを選ばない。転送量の上限待ちに戻り、次の確認でほかのアカウントを選ぶ
    await updateRecord(sw.to, { checkAgainAt: now + RECHECK_MS });
    runtime.trafficWaitUntil = Date.now() + TRAFFIC_RECHECK_MS;
    return;
  }
  const after = await readAccounts();
  runtime.trafficWaitUntil = 0;
  runtime.trafficLeft = null;
  runtime.budget = null;
  runtime.cleanedAt = 0;
  runtime.resumeHint = null;
  await logEvent(
    'info',
    `転送量が尽きたため、Linkexのアカウントを ${accountName(before, res.fromUid)} から ${accountName(after, sw.to)} に切り替えました`,
  );
  knownUid = sw.to;
  accountLabel = after && after.accounts.length >= 2 ? accountName(after, sw.to) : null;
}

/**
 * 1分に1回、アカウントの一覧を見て、ユーザーが Web版で切り替えていたら、そのアカウントで続ける
 * （前のアカウントのコピーの印を外し、転送量や容量の見込みを捨てる）。
 * 今使っていないアカウントの期限の延長と転送量の確認は、account-maintenance.ts が1時間ごとに行う
 */
export async function watchAccounts(): Promise<void> {
  const now = Date.now();
  if (now - accountsWatchedAt < ACCOUNTS_WATCH_MS) return;
  accountsWatchedAt = now;
  const s = await readAccounts();
  if (!s) return;

  if (knownUid !== null && s.currentUid !== knownUid) {
    await logEvent('info', `Linkexのアカウントが ${accountName(s, s.currentUid)} に切り替えられたので、そのアカウントで続けます`);
    await releaseOldCopies('ほかで切り替えられたときに Linkex 側で処理中だった', s.currentUid);
    runtime.trafficWaitUntil = 0;
    runtime.cleanedAt = 0;
    runtime.trafficLeft = null;
    runtime.budget = null;
    runtime.resumeHint = null;
    refreshFrame();
  }
  knownUid = s.currentUid;
  accountLabel = s.accounts.length >= 2 ? accountName(s, s.currentUid) : null;
}

let resumeCheckedAt = 0;
/**
 * 全部のアカウントが尽きて待っているとき、いちばん早く戻りそうなアカウントを表示用に覚え、
 * その時刻を過ぎていれば切り替えの準備に入る（今のアカウントなら、今までどおり5分ごとの確認に任せる）
 */
export async function maybeResume(): Promise<void> {
  const now = Date.now();
  if (now - resumeCheckedAt < RESUME_CHECK_MS) return;
  resumeCheckedAt = now;
  const settings = await loadSettings();
  if (!settings.switchAccounts) {
    runtime.resumeHint = null;
    return;
  }
  const s = await readAccounts();
  if (!s) return;
  const next = nextResume(s, await loadRecords(), settings.accountsDisabled, now);
  runtime.resumeHint = next ? { name: accountName(s, next.uid), at: next.at } : null;
  if (next && next.at <= now && next.uid !== s.currentUid) {
    runtime.switching = { reason: 'traffic', since: now, to: next.uid };
    await logEvent('info', `${accountName(s, next.uid)} の転送量が戻っている見込みなので、切り替えて確かめます`);
  }
}

/**
 * アカウントが切り替わったとき、Linkex 側で処理中だった件から前のアカウントのコピーの印を外す
 * （新しいアカウントでは使えないため。JD2 に渡し済みの件は見届けを続け、それ以外は新しいアカウントで取り直す）
 * currentUid があれば、そのアカウントで保存した件は外さない（切り替わった後に始めた件のコピーが、持ち主のないまま残るため）
 */
async function releaseOldCopies(why: string, currentUid?: string | null): Promise<void> {
  // 読んでから書くまでに担当が段階を進めても取りこぼさないよう、書く直前の件で決めて1回で書く
  const now = Date.now();
  const released = await mutateQueue((items) => {
    let n = 0;
    for (const i of items) {
      if (!IN_STORAGE_STATES.includes(i.state)) continue;
      if (currentUid && i.copyUid === currentUid) continue;
      Object.assign(i, resetAfterSwitch(i, now), { updatedAt: now });
      n++;
    }
    return n;
  });
  if (released > 0) {
    await logEvent(
      'warn',
      `${why} ${released}件は、前のアカウントにコピーが残っている場合があります（新しいアカウントで取り直します）`,
    );
  }
}
