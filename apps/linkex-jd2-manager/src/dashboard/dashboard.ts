import { send } from '../shared/messages';
import { formatBytes, linkexPeek } from '../shared/linkex-api';
import { type NumberSettingKey, SETTING_RANGES, type Settings } from '../shared/settings';
import { setupQueueView } from './queue-view';
import { setupAccountsView } from './accounts-view';
import { setupWatchView } from './watch-view';
import { setupTabsView } from './tabs-view';
import { setupToolsView } from './tools-view';
import { combinedTraffic, currentAccountName } from '../shared/accounts';
import { setMeter } from '../ui/summary';
import { secondPress } from '../ui/confirm';
import { watchHashes } from '../shared/hash-store';
import { exportHashes, fileStamp, parseHashExport, searchHashes, type HashRecords } from '../shared/records-io';
import { downloadText } from '../ui/download';
import { cleanupRemovesFinished } from '../shared/jd2-status';
import { errorText } from '../shared/error-text';
import { el } from '../ui/dom';
import { checkInboxUrl, pingInbox } from '../../../../packages/jd2-common/src/inbox.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const queueView = setupQueueView();

/** 失敗を、どのタブからも見える画面上部のお知らせに出す */
function showError(e: unknown) {
  queueView.showNotice(`うまくいきませんでした: ${errorText(e)}`);
}

/** ボタンを押している間は無効にして、例外は画面に出す */
function action(button: HTMLButtonElement, fn: () => Promise<void>) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await fn();
    } catch (e) {
      showError(e);
    } finally {
      button.disabled = false;
    }
  });
}

// ---------- 見張り ----------
setupWatchView(showError);

// ---------- タブ整理 ----------
setupTabsView(showError);

// ---------- タブ ----------
const TABS = ['queue', 'watch', 'tabs', 'log', 'settings'];
/** #queue-error・#queue-held のように、キューの絞り込みまで指すことがある（通知や「失敗」の札から開いたとき） */
function showTab() {
  const [name, filter] = location.hash.slice(1).split('-');
  const tab = TABS.includes(name) ? name : 'queue';
  if (tab === 'queue' && filter) {
    queueView.showFilter(filter);
    // 同じ所をもう一度押しても効くように、絞り込みの分は消しておく
    history.replaceState(null, '', '#queue');
  }
  for (const p of document.querySelectorAll<HTMLElement>('[data-page]')) p.hidden = p.dataset.page !== tab;
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((a) => {
    const active = a.dataset.tab === tab;
    a.classList.toggle('active', active);
    // タブはページ内のリンクなので、今のページを aria-current で伝える
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}
window.addEventListener('hashchange', showTab);
showTab();

// ---------- Linkex の状態 ----------
const accountsView = setupAccountsView();

async function refreshLinkex() {
  try {
    const [usage, traffic] = await Promise.all([linkexPeek.usage(), linkexPeek.traffic()]);
    $('usage-text').textContent = `${formatBytes(usage.usedSpace)} / ${formatBytes(usage.totalSpace)}`;
    setMeter($('usage-bar'), usage.usedSpace, usage.totalSpace, '容量の使い具合');
    $('traffic-text').textContent = `${formatBytes(traffic.usedTraffic)} / ${formatBytes(traffic.totalTraffic)}`;
    setMeter($('traffic-bar'), traffic.usedTraffic, traffic.totalTraffic, '転送量の使い具合');
    queueView.setTraffic(traffic);
    const current = { used: traffic.usedTraffic, total: traffic.totalTraffic };
    const view = await accountsView.refresh(current);
    // 見積もりは、切り替えに使うアカウント全部の残りで出す
    if (view) queueView.setTraffic(combinedTraffic(view, current, Date.now()));
    showAccountName(currentAccountName(view?.snapshot ?? null));
  } catch (e) {
    void accountsView.refresh(null);
    $('usage-text').textContent = '取得できません';
    $('usage-text').title = errorText(e);
    $('traffic-text').textContent = '-';
    throw e;
  }
}
action($('linkex-refresh'), refreshLinkex);

/** アカウントが2つ以上のときは、上部の転送量に今のアカウント名を添える */
function showAccountName(name: string | null) {
  $('traffic-label').textContent = name ? `転送量（${name}・直近24時間）` : '転送量（直近24時間・目安）';
}
action($('linkex-open'), async () => {
  const res = await send({ type: 'linkex.openTab' });
  if (!res.ok) throw new Error(res.error);
});

// ---------- JD2 ----------
action($('jd-test'), async () => {
  const statusEl = $('jd-status');
  statusEl.textContent = '確認中…';
  statusEl.className = 'muted';
  // 入力中（未保存）の設定ではなく、保存済みの設定で試す。書き換えて保存していなければ、そう添える
  const unsaved = formDirty ? '（保存済みの設定で試しました。変えた接続先は「保存」を押すと使われます）' : '';
  const res = await send({ type: 'jd.info' });
  if (res.ok) {
    const j = res.data;
    const num = (n: number | null) => (n === null ? '?' : String(n));
    const perHost = j.perHostEnabled === false ? '制限なし' : num(j.perHost);
    statusEl.textContent = `接続OK（JD2 ビルド ${j.version}）・JD2の設定: 同時ダウンロード ${num(j.maxDownloads)}・同じホストから ${perHost}・1ファイルの分割数 ${num(j.chunks)}`;
    // Linkexのファイルはすべて同じCDNから来るので、同じホストからの数が1だと1件ずつしか落ちない
    if (j.perHostEnabled !== false && j.perHost === 1) {
      statusEl.textContent += '。同じホストからの数が1なので、1件ずつ落とします（JD2の「設定 → 一般」で変えられます）';
    }
    // 完了した件をすぐ一覧から消されると、受け取った量が足りているかを確かめられず、消えたことで完了とみなすしかない
    if (cleanupRemovesFinished(j.cleanup)) {
      statusEl.textContent +=
        '。JD2が完了したダウンロードを一覧からすぐ消す設定なので、受け取った量が足りているかを確かめられません' +
        '（JD2の「設定 → 一般 → 完了したダウンロードを削除」を「しない」か「終了時」にするのがおすすめです）';
    }
    statusEl.textContent += unsaved;
    statusEl.className = 'ok';
  } else {
    statusEl.textContent = res.error + unsaved;
    statusEl.className = 'ng';
  }
});

// ---------- 設定 ----------
const form = $<HTMLFormElement>('settings');
/** 読み込んだ後・保存した後に、書き換えたものがあるか */
let formDirty = false;
form.addEventListener('input', () => (formDirty = true));

/** 範囲の外の数値は丸めて保存するので、丸めたことを知らせる */
/** 数の欄を範囲（shared/settings.ts の SETTING_RANGES）に丸め、丸めたら欄も書き換えて adjusted に書く */
function clampField(form: HTMLFormElement, name: NumberSettingKey, label: string, adjusted: string[]): number {
  const { min, max } = SETTING_RANGES[name];
  const input = form.elements.namedItem(name) as HTMLInputElement;
  const raw = Number(input.value);
  const value = Math.min(max, Math.max(min, Math.floor(Number.isFinite(raw) ? raw : min)));
  if (String(value) !== input.value.trim()) {
    adjusted.push(`${label}を${value}に`);
    input.value = String(value);
  }
  return value;
}

async function loadSettingsIntoForm() {
  const res = await send({ type: 'settings.get' });
  if (!res.ok) {
    const saved = $('settings-saved');
    saved.textContent = `設定を読み込めませんでした（このページを読み込み直してください）: ${res.error}`;
    saved.className = 'ng';
    return;
  }
  const s = res.data;
  (form.elements.namedItem('jdUrl') as HTMLInputElement).value = s.jdUrl;
  (form.elements.namedItem('downloadDir') as HTMLInputElement).value = s.downloadDir;
  (form.elements.namedItem('inboxUrl') as HTMLInputElement).value = s.inboxUrl;
  (form.elements.namedItem('apiIntervalMs') as HTMLInputElement).value = String(s.apiIntervalMs);
  (form.elements.namedItem('maxDownloads') as HTMLInputElement).value = String(s.maxDownloads);
  (form.elements.namedItem('parallelItems') as HTMLInputElement).value = String(s.parallelItems);
  (form.elements.namedItem('prefetchItems') as HTMLInputElement).value = String(s.prefetchItems);
  (form.elements.namedItem('watchIntervalHours') as HTMLInputElement).value = String(s.watchIntervalHours);
  (form.elements.namedItem('directDownload') as HTMLInputElement).checked = s.directDownload;
  (form.elements.namedItem('forceStart') as HTMLInputElement).checked = s.forceStart;
  (form.elements.namedItem('cleanupLeftovers') as HTMLInputElement).checked = s.cleanupLeftovers;
  (form.elements.namedItem('notifications') as HTMLInputElement).checked = s.notifications;
  (form.elements.namedItem('notifyEachShare') as HTMLInputElement).checked = s.notifyEachShare;
  (form.elements.namedItem('fixExtensions') as HTMLInputElement).checked = s.fixExtensions;
  (form.elements.namedItem('autoStartOnAdd') as HTMLInputElement).checked = s.autoStartOnAdd;
  (form.elements.namedItem('autoResumeJd') as HTMLInputElement).checked = s.autoResumeJd;
  (form.elements.namedItem('tidyJdList') as HTMLInputElement).checked = s.tidyJdList;
  (form.elements.namedItem('autoClearShares') as HTMLInputElement).checked = s.autoClearShares;
  (form.elements.namedItem('closeDuplicateTabs') as HTMLInputElement).checked = s.closeDuplicateTabs;
  (form.elements.namedItem('closeTabAfterAdd') as HTMLInputElement).checked = s.closeTabAfterAdd;
  formDirty = false;
}
form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const v = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const adjusted: string[] = [];
  const patch: Partial<Settings> = {
    jdUrl: v('jdUrl').value.trim(),
    downloadDir: v('downloadDir').value.trim(),
    inboxUrl: v('inboxUrl').value.trim(),
    apiIntervalMs: clampField(form, 'apiIntervalMs', 'APIを呼ぶ間隔', adjusted),
    maxDownloads: clampField(form, 'maxDownloads', 'JD2に渡しておく数', adjusted),
    parallelItems: clampField(form, 'parallelItems', '同時に処理する数', adjusted),
    directDownload: v('directDownload').checked,
    forceStart: v('forceStart').checked,
    prefetchItems: clampField(form, 'prefetchItems', '先に保存しておく数', adjusted),
    watchIntervalHours: clampField(form, 'watchIntervalHours', '見張りの間隔', adjusted),
    cleanupLeftovers: v('cleanupLeftovers').checked,
    notifications: v('notifications').checked,
    notifyEachShare: v('notifyEachShare').checked,
    fixExtensions: v('fixExtensions').checked,
    autoStartOnAdd: v('autoStartOnAdd').checked,
    autoResumeJd: v('autoResumeJd').checked,
    tidyJdList: v('tidyJdList').checked,
    autoClearShares: v('autoClearShares').checked,
    closeDuplicateTabs: v('closeDuplicateTabs').checked,
    closeTabAfterAdd: v('closeTabAfterAdd').checked,
  };
  const res = await send({ type: 'settings.set', patch });
  const saved = $('settings-saved');
  clearTimeout(savedTimer);
  if (res.ok) {
    formDirty = false;
    // 「http://」を補うなど、そろえた形で保存したので、欄にも出す
    v('jdUrl').value = res.data.jdUrl;
    v('inboxUrl').value = res.data.inboxUrl;
    saved.textContent = adjusted.length ? `保存しました（範囲の外だったので、${adjusted.join('・')}直しました）` : '保存しました';
    saved.className = 'ok';
    // 丸めたことは読めるよう残し、うまくいっただけのときは少しで消す
    if (!adjusted.length) savedTimer = setTimeout(() => (saved.textContent = ''), 3000);
  } else {
    // 失敗は、読めるよう消さずに残す
    saved.textContent = `保存に失敗: ${res.error}`;
    saved.className = 'ng';
  }
});
let savedTimer: ReturnType<typeof setTimeout> | undefined;

// 受け口は、保存する前の接続先でも確かめられる
action($('inbox-test'), async () => {
  const status = $('inbox-status');
  const checked = checkInboxUrl((form.elements.namedItem('inboxUrl') as HTMLInputElement).value);
  if (!checked.ok || !checked.url) {
    status.textContent = checked.ok ? '接続先が空なので、受け取りません' : checked.error;
    status.className = checked.ok ? 'muted' : 'ng';
    return;
  }
  status.textContent = '確認中…';
  status.className = 'muted';
  const ok = await pingInbox(checked.url);
  status.textContent = ok
    ? 'つながりました。「保存」を押すと、1分ごとに受け取ります'
    : 'つながりません。受け口が動いているか確かめてください';
  status.className = ok ? 'ok' : 'ng';
});

// ---------- 自己診断・書き出しと読み込み ----------
setupToolsView({ action, onError: showError, onSettingsReplaced: loadSettingsIntoForm });

// ---------- 起動時 ----------
void loadSettingsIntoForm();
// 取れなかったことは、容量の欄に「取得できません」と出る
const refreshQuietly = () => refreshLinkex().catch(() => undefined);
void refreshQuietly();
// 容量・転送量は1分ごとに取り直す（画面が見えているときだけ）
setInterval(() => {
  if (document.visibilityState === 'visible') void refreshQuietly();
}, 60_000);

// ---------- ダウンロード済みの記録 ----------
let hashRecords: HashRecords = {};
/** 探した結果として出す数の上限（多すぎると描くのが重いため） */
const HASH_HITS_LIMIT = 100;
/** 今の検索で出している記録の中身（「表示中を消す」で消す） */
let shownHashes: string[] = [];

const showHashCount = (hashes: HashRecords) => {
  hashRecords = hashes;
  $('hashes-count').textContent = `${Object.keys(hashRecords).length.toLocaleString()}件`;
  renderHashHits();
};

/** 検索欄に入れた名前で記録を探して出す（空なら何も出さない） */
function renderHashHits() {
  const query = $<HTMLInputElement>('hashes-search').value;
  const list = $('hashes-hits');
  const note = $('hashes-search-note');
  const removeShown = $('hashes-remove-shown');
  list.textContent = '';
  shownHashes = [];
  if (!query.trim()) {
    note.hidden = true;
    removeShown.hidden = true;
    return;
  }
  const { total, hits } = searchHashes(hashRecords, query, HASH_HITS_LIMIT);
  shownHashes = hits.map((h) => h.hash);
  note.hidden = false;
  note.textContent =
    total === 0
      ? '当てはまる記録はありません'
      : total > hits.length
        ? `${total.toLocaleString()}件のうち新しい${hits.length}件を出しています`
        : `${total.toLocaleString()}件`;
  removeShown.hidden = hits.length === 0;
  removeShown.textContent = `表示中の${hits.length}件を消す`;
  for (const hit of hits) {
    const li = el('li');
    const name = el('span', '', hit.name);
    const when = el('span', 'muted', new Date(hit.at).toLocaleString());
    const button = el('button', 'small', '消す');
    button.type = 'button';
    button.setAttribute('aria-label', `${hit.name} の記録を消す`);
    button.title = '記録から消すと、次に同じ中身を追加したときにもう一度ダウンロードします';
    button.addEventListener('click', () => void removeHashRecords([hit.hash], button));
    li.append(name, when, button);
    list.append(li);
  }
}

async function removeHashRecords(hashes: string[], button: HTMLButtonElement) {
  button.disabled = true;
  try {
    const res = await send({ type: 'hashes.remove', hashes });
    if (!res.ok) throw new Error(res.error);
  } catch (e) {
    showError(e);
  } finally {
    button.disabled = false;
  }
}

/** 拡張機能の保存領域の使用量を出す */
async function showStorageUsage() {
  try {
    const bytes = await chrome.storage.local.getBytesInUse(null);
    $('storage-usage').textContent = formatBytes(bytes);
  } catch {
    $('storage-usage').textContent = '取得できません';
  }
}

watchHashes(showHashCount);
void showStorageUsage();
let usageTimer: ReturnType<typeof setTimeout> | undefined;
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area !== 'local') return;
  // 処理中は何度も変わるので、まとめて数え直す
  clearTimeout(usageTimer);
  usageTimer = setTimeout(() => void showStorageUsage(), 2_000);
});
$('hashes-search').addEventListener('input', () => renderHashHits());
$('hashes-remove-shown').addEventListener('click', (ev) => {
  const button = ev.currentTarget as HTMLButtonElement;
  if (!secondPress(button, `もう一度押すと${shownHashes.length}件を消します`)) return;
  void removeHashRecords([...shownHashes], button);
});
$('hashes-export').addEventListener('click', () => {
  const now = Date.now();
  downloadText(`linkex-jd2-manager-downloaded-${fileStamp(now)}.json`, exportHashes(hashRecords, now), 'application/json');
});
$('hashes-import').addEventListener('click', () => $<HTMLInputElement>('hashes-import-file').click());
$<HTMLInputElement>('hashes-import-file').addEventListener('change', async (ev) => {
  const input = ev.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const parsed = parseHashExport((await file.text()).replace(/^\uFEFF/, ''));
    if (!parsed.ok) throw new Error(parsed.error);
    const res = await send({ type: 'hashes.import', hashes: parsed.hashes });
    if (!res.ok) throw new Error(res.error);
    queueView.showNotice(
      `ダウンロード済みの記録を読み込みました（${Object.keys(parsed.hashes).length}件のうち、新しく増えたのは ${res.data}件${parsed.skipped ? `。形が崩れていた ${parsed.skipped}件は読み飛ばしました` : ''}）`,
    );
  } catch (e) {
    showError(e);
  }
});
$('hashes-clear').addEventListener('click', async (ev) => {
  const button = ev.currentTarget as HTMLButtonElement;
  if (!secondPress(button, 'もう一度押すと記録を消します')) return;
  button.disabled = true;
  try {
    const res = await send({ type: 'hashes.clear' });
    if (!res.ok) throw new Error(res.error);
  } catch (e) {
    showError(e);
  } finally {
    button.disabled = false;
  }
});
