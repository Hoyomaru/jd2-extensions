/** 自己診断（専用ページの「設定」から）。JD2・Linkex・保存領域を順に確かめて、結果を返す。書き換えはしない */
import { type DiagLine, jdLines, linkexLines, queueLines, settingsLine } from '../shared/diagnose';
import { describeError, errorText, linkexFailureText } from '../shared/error-text';
import { formatBytes } from '../shared/files';
import { linkexEndpoints } from '../shared/linkex-endpoints';
import { EVENTS_KEY, type EventEntry } from '../shared/queue';
import { isFailing, normalizeWatches, WATCHES_KEY } from '../shared/share-watch';
import { getInfo } from './jd2';
import { readAccounts } from './linkex-accounts';
import { callLinkex } from './linkex-tab';
import { loadSettings } from './settings-store';
import { peekQueue, readEngine } from './store';

async function checkLinkex(): Promise<{ ms: number; error?: string }> {
  const startedAt = Date.now();
  const { method, path } = linkexEndpoints.usage();
  // 診断のために固定タブを新しく開かない
  const error = await callLinkex({ method, path }, { noNewTab: true }).then(
    (r) => (r.ok ? undefined : linkexFailureText(r)),
    (e) => describeError(errorText(e)),
  );
  return { ms: Date.now() - startedAt, ...(error === undefined ? {} : { error }) };
}

export async function diagnose(): Promise<DiagLine[]> {
  const [jd, linkex] = await Promise.all([
    getInfo().then(
      (info) => ({ info }),
      (e) => ({ error: errorText(e) }),
    ),
    checkLinkex(),
  ]);
  const accounts = await readAccounts({ fresh: true, noNewTab: true }).catch(() => null);
  const [engine, items, settings, stored, bytes] = await Promise.all([
    readEngine(),
    peekQueue(),
    loadSettings(),
    chrome.storage.local.get([WATCHES_KEY, EVENTS_KEY]),
    chrome.storage.local.getBytesInUse(null),
  ]);
  const watches = normalizeWatches(stored[WATCHES_KEY]);
  const events = (stored[EVENTS_KEY] as EventEntry[] | undefined) ?? [];
  const problems = (level: EventEntry['level']) => events.filter((e) => e.level === level).length;
  return [
    ...jdLines(jd),
    ...linkexLines(linkex, accounts && { count: accounts.accounts.length, current: Boolean(accounts.currentUid) }),
    ...queueLines(engine, items, { watched: watches.length, failing: watches.filter(isFailing).length }),
    { label: '処理ログ', state: 'info', text: `${events.length}件（警告 ${problems('warn')}・エラー ${problems('error')}）` },
    { label: '保存領域', state: 'info', text: formatBytes(bytes) },
    settingsLine(settings),
  ];
}
