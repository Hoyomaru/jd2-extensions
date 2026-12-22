/** 全体の状況の知らせ方：画面上部に出す文と、共有1つ分が終わったときの知らせ */
import { formatBytes } from '../shared/files';
import { FINISHED_STATES, type EngineState, type QueueItem } from '../shared/queue';
import { runtime } from './engine-runtime';
import { notify } from './notify';
import { logEvent } from './store';

/** 転送量の上限で待っているときの文（この文で始まるかで、もう待機に入っているかも見る） */
export const TRAFFIC_WAIT_MESSAGE = '転送量の上限に達したため待機中';

/** 画面上部に出す今の状況。待っているだけ（新しく進められる件がない）なら waiting */
export function statusMessage(
  items: QueueItem[],
  downloading: number,
  waiting: number,
  maxDownloads: number,
  /** 担当が動いている件（ID がキー） */
  workers: ReadonlyMap<string, unknown>,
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

/** 上限待ちの表示。全部のアカウントが尽きているときは、次に再開を試す時刻とアカウントを添える */
function trafficWaitMessage(): string {
  const hint = runtime.resumeHint;
  if (!hint || hint.at <= Date.now()) return TRAFFIC_WAIT_MESSAGE;
  const d = new Date(hint.at);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = `${sameDay ? '' : `${d.getMonth() + 1}/${d.getDate()} `}${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${TRAFFIC_WAIT_MESSAGE}（${time}ごろに ${hint.name} で再開）`;
}

/** 共有1つ分が終わったとみなすのは、最後の件がこの時間内に終わったときだけ（待ちの件を外しただけのときは知らせない） */
const SHARE_DONE_RECENT_MS = 5 * 60_000;

/**
 * 前の周回では終わっていない件があった共有のうち、今は全部終わった（完了・省略・失敗）ものを知らせる。
 * キュー全体が終わったときは finish がまとめて知らせるので、ここは他の共有がまだ残っているときだけ
 */
export async function noticeFinishedShares(items: QueueItem[]): Promise<void> {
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
