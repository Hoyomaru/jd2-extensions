/**
 * 自己診断の結果の形と、文の作り方。chrome・Linkex・JD2 は触らない（調べるのは background/diagnose.ts）。
 * 結果は不具合の報告にそのまま貼れるよう、ファイルや共有の名前・URL・アカウント名・保存先のパスは入れない
 */
import type { JdInfo } from './messages';
import { type EngineState, GROUP_LABELS, isHeld, type QueueItem, summarizeQueue } from './queue.ts';
import { DEFAULT_SETTINGS, type Settings } from './settings.ts';
import { cleanupRemovesFinished } from './jd2-status.ts';

/** ok: 問題なし / warn: 動くが気をつけたい / ng: 直さないと動かない / info: ただの様子 */
export type DiagState = 'ok' | 'warn' | 'ng' | 'info';
export interface DiagLine {
  label: string;
  state: DiagState;
  text: string;
}

export const DIAG_MARKS: Record<DiagState, string> = { ok: '✔', warn: '⚠', ng: '✖', info: '・' };

export function jdLines(res: { info: JdInfo } | { error: string }): DiagLine[] {
  if ('error' in res) return [{ label: 'JD2', state: 'ng', text: res.error }];
  const { info } = res;
  const num = (n: number | null) => (n === null ? '?' : String(n));
  const perHost = info.perHostEnabled === false ? '制限なし' : num(info.perHost);
  const lines: DiagLine[] = [
    {
      label: 'JD2',
      state: 'ok',
      text: `つながる（ビルド ${info.version}・同時ダウンロード ${num(info.maxDownloads)}・同じホストから ${perHost}・分割 ${num(info.chunks)}）`,
    },
  ];
  if (cleanupRemovesFinished(info.cleanup)) {
    lines.push({
      label: 'JD2の設定',
      state: 'warn',
      text: '完了したダウンロードを一覧からすぐ消す設定なので、受け取った量が足りているかを確かめられません',
    });
  }
  return lines;
}

/** res: Linkex の API を1回呼んだ結果（error は原因と対処がわかる文） */
export function linkexLines(
  res: { ms: number; error?: string },
  accounts: { count: number; current: boolean } | null,
): DiagLine[] {
  const sec = (res.ms / 1000).toFixed(1);
  return [
    res.error === undefined
      ? { label: 'Linkex', state: 'ok', text: `応答する（${sec}秒）` }
      : { label: 'Linkex', state: 'ng', text: `${res.error}（${sec}秒）` },
    accounts === null
      ? { label: 'アカウント', state: 'warn', text: '一覧を読めませんでした（Linkexにログインしているか確かめてください）' }
      : accounts.current
        ? { label: 'アカウント', state: 'ok', text: `${accounts.count}個` }
        : {
            label: 'アカウント',
            state: 'ng',
            text: `${accounts.count}個。今使っているアカウントが分かりません（ログインし直してください）`,
          },
  ];
}

export function queueLines(
  engine: EngineState | undefined,
  items: readonly QueueItem[],
  shares: { watched: number; failing: number },
): DiagLine[] {
  const s = summarizeQueue(items);
  const groups = (Object.keys(GROUP_LABELS) as (keyof typeof GROUP_LABELS)[]).map((g) => `${GROUP_LABELS[g]} ${s.counts[g]}`);
  const held = items.filter(isHeld).length;
  const bad = engine?.status === 'stopped' || engine?.status === 'crashed';
  const lines: DiagLine[] = [
    {
      label: '処理',
      state: bad ? 'ng' : 'info',
      text: `${engine?.status ?? '未開始'}${engine?.waitingFor ? `（${engine.waitingFor} 待ち）` : ''}`,
    },
    { label: 'キュー', state: 'info', text: `${s.total}件（${groups.join('・')}）` },
  ];
  if (held)
    lines.push({
      label: 'JD2で停止中',
      state: 'warn',
      text: `${held}件（専用ページのキューの「止まっている件を再開」で続けられます）`,
    });
  if (shares.watched) {
    lines.push({
      label: '見張り',
      state: shares.failing ? 'warn' : 'info',
      text: `${shares.watched}件${shares.failing ? `（続けて読めていない共有 ${shares.failing}件）` : ''}`,
    });
  }
  return lines;
}

/** 初期値から変えた設定。中身を見せたくないもの（接続先・保存先・アカウント）は、変えたことだけを出す */
export function settingsLine(s: Settings): DiagLine {
  const secret: ReadonlySet<keyof Settings> = new Set(['jdUrl', 'inboxUrl', 'downloadDir', 'accountsDisabled']);
  const changed = (Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[])
    .filter((k) => JSON.stringify(s[k]) !== JSON.stringify(DEFAULT_SETTINGS[k]))
    .map((k) => (secret.has(k) ? `${k}=変更あり` : `${k}=${String(s[k])}`));
  return { label: '変えた設定', state: 'info', text: changed.join('・') || 'なし' };
}

/** 不具合の報告に貼る文 */
export function diagText(lines: DiagLine[], about: string): string {
  return [about, ...lines.map((l) => `${DIAG_MARKS[l.state]} ${l.label}：${l.text}`)].join('\n');
}
