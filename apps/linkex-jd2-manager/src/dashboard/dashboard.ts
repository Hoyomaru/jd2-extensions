import { send } from '../shared/messages';
import { linkexPeek } from '../shared/linkex-api';
import { type NumberSettingKey, SETTING_RANGES, type Settings } from '../shared/settings';
import { setupQueueView } from './queue-view';
import { setupAccountsView } from './accounts-view';
import { setupWatchView } from './watch-view';
import { setupTabsView } from './tabs-view';
import { setupToolsView } from './tools-view';
import { combinedTraffic, currentAccountName } from '../shared/accounts';
import { showUsage } from '../ui/summary';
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
    showUsage($('usage-text'), usage.usedSpace, usage.totalSpace);
    showUsage($('traffic-text'), traffic.usedTraffic, traffic.totalTraffic);
    queueView.setTraffic(traffic);
    const current = { used: traffic.usedTraffic, total: traffic.totalTraffic };
    const view = await accountsView.refresh(current);
    // 見積もりは、切り替えに使うアカウント全部の残りで出す
    if (view) queueView.setTraffic(combinedTraffic(view, current, Date.now()));
    // アカウントが2つ以上のときは、どのアカウントの転送量かを添える
    $('traffic-account').textContent = currentAccountName(view?.snapshot ?? null) ?? '';
  } catch (e) {
    void accountsView.refresh(null);
    $('usage-text').textContent = '取得できません';
    $('usage-text').className = '';
    $('usage-text').title = errorText(e);
    $('traffic-text').textContent = '-';
  }
}

action($('linkex-open'), async () => {
  const res = await send({ type: 'linkex.openTab' });
  if (!res.ok) throw new Error(res.error);
});

// ---------- 設定 ----------
// 変えたらすぐ保存する（文字と数は、欄を離れたとき）。結果は、その欄の下に出す
const settingsPage = document.querySelector<HTMLElement>('[data-page="settings"]')!;
const TEXT_SETTINGS = ['jdUrl', 'downloadDir', 'inboxUrl'] as const;
const NUMBER_SETTINGS = Object.keys(SETTING_RANGES) as NumberSettingKey[];
const SWITCH_SETTINGS = [
  'forceStart',
  'fixExtensions',
  'directDownload',
  'cleanupLeftovers',
  'autoStartOnAdd',
  'autoResumeJd',
  'tidyJdList',
  'autoClearShares',
  'closeDuplicateTabs',
  'closeTabAfterAdd',
  'notifications',
  'notifyEachShare',
] as const;
type SettingField = (typeof TEXT_SETTINGS)[number] | NumberSettingKey | (typeof SWITCH_SETTINGS)[number];

const fieldOf = (name: SettingField) => settingsPage.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;

/** 欄の下に結果を出す。うまくいっただけのもの（brief）は、少しで消す */
function showResult(name: SettingField, text: string, kind: '' | 'ok' | 'ng' | 'muted' = '', brief = false) {
  const result = fieldOf(name).closest('.setting')!.querySelector<HTMLElement>('.result')!;
  result.textContent = text;
  result.className = `result ${kind}`.trim();
  if (!brief) return;
  setTimeout(() => {
    if (result.textContent === text) result.textContent = '';
  }, 3000);
}

/** 欄ごとの、最後の保存（できれば true）。接続テストは、これを待ってから試す */
const saves = new Map<SettingField, Promise<boolean>>();

/** 1つの設定を保存する。できなければ理由を出して false */
function saveSetting<K extends SettingField>(name: K, value: Settings[K], done: (saved: Settings) => void): Promise<boolean> {
  const saving = send({ type: 'settings.set', patch: { [name]: value } }).then((res) => {
    if (res.ok) done(res.data);
    else showResult(name, `保存していません: ${res.error}`, 'ng');
    return res.ok;
  });
  saves.set(name, saving);
  return saving;
}

for (const name of TEXT_SETTINGS) {
  const input = fieldOf(name);
  input.addEventListener('change', () => {
    void saveSetting(name, input.value.trim(), (saved) => {
      // 「http://」を補うなど、そろえた形で保存したものを欄にも出す
      input.value = saved[name];
      showResult(name, '保存しました', 'ok', true);
    });
  });
}

for (const name of NUMBER_SETTINGS) {
  const input = fieldOf(name);
  input.addEventListener('change', () => {
    // 範囲の外は丸めて保存し、丸めたことを知らせる
    const { min, max } = SETTING_RANGES[name];
    const raw = Number(input.value);
    const value = Math.min(max, Math.max(min, Math.floor(Number.isFinite(raw) ? raw : min)));
    const adjusted = String(value) !== input.value.trim();
    input.value = String(value);
    void saveSetting(name, value, () => {
      showResult(name, adjusted ? `範囲の外だったので、${value}にして保存しました` : '保存しました', 'ok', !adjusted);
    });
  });
}

const cleanupConfirm = $('cleanup-confirm');
async function saveSwitch(name: (typeof SWITCH_SETTINGS)[number]) {
  const input = fieldOf(name);
  const ok = await saveSetting(name, input.checked, () => showResult(name, ''));
  // 保存できなかったら、見た目も元に戻す
  if (!ok) input.checked = !input.checked;
  syncSwitches();
}
/** ほかの設定がオンのときだけ効く設定を、効かない間は押せなくする */
function syncSwitches() {
  fieldOf('notifyEachShare').disabled = !fieldOf('notifications').checked;
}
for (const name of SWITCH_SETTINGS) {
  const input = fieldOf(name);
  input.addEventListener('change', () => {
    if (name === 'cleanupLeftovers') {
      // 元からあったファイルまで消えるので、オンにする前に確かめる
      cleanupConfirm.hidden = !input.checked;
      if (input.checked) {
        input.checked = false;
        $('cleanup-no').focus();
        return;
      }
    }
    void saveSwitch(name);
  });
}
$('cleanup-yes').addEventListener('click', () => {
  cleanupConfirm.hidden = true;
  fieldOf('cleanupLeftovers').checked = true;
  fieldOf('cleanupLeftovers').focus();
  void saveSwitch('cleanupLeftovers');
});
$('cleanup-no').addEventListener('click', () => {
  cleanupConfirm.hidden = true;
  fieldOf('cleanupLeftovers').focus();
});

async function loadSettings() {
  const res = await send({ type: 'settings.get' });
  if (!res.ok) {
    showError(`設定を読み込めませんでした（このページを読み込み直してください）: ${res.error}`);
    return;
  }
  const s = res.data;
  for (const name of TEXT_SETTINGS) fieldOf(name).value = s[name];
  for (const name of NUMBER_SETTINGS) fieldOf(name).value = String(s[name]);
  for (const name of SWITCH_SETTINGS) fieldOf(name).checked = s[name];
  cleanupConfirm.hidden = true;
  syncSwitches();
}

// ---------- 接続テスト ----------
action($('jd-test'), async () => {
  // 書き換えた直後に押したときは、保存が済むのを待つ。保存できない接続先なら、その理由が出ている
  if ((await saves.get('jdUrl')) === false) return;
  showResult('jdUrl', '確認中…', 'muted');
  const res = await send({ type: 'jd.info' });
  if (!res.ok) {
    showResult('jdUrl', res.error, 'ng');
    return;
  }
  const j = res.data;
  const num = (n: number | null) => (n === null ? '?' : String(n));
  const perHost = j.perHostEnabled === false ? '制限なし' : num(j.perHost);
  let text = `接続できました（JD2 ビルド ${j.version}）。JD2の設定: 同時ダウンロード ${num(j.maxDownloads)}・同じホストから ${perHost}・1ファイルの分割数 ${num(j.chunks)}`;
  // Linkexのファイルはすべて同じCDNから来るので、同じホストからの数が1だと1件ずつしか落ちない
  if (j.perHostEnabled !== false && j.perHost === 1) {
    text += '。同じホストからの数が1なので、1件ずつ落とします（JD2の「設定 → 一般」で変えられます）';
  }
  // 完了した件をすぐ一覧から消されると、受け取った量が足りているかを確かめられず、消えたことで完了とみなすしかない
  if (cleanupRemovesFinished(j.cleanup)) {
    text +=
      '。JD2が完了したダウンロードを一覧からすぐ消す設定なので、受け取った量が足りているかを確かめられません' +
      '（JD2の「設定 → 一般 → 完了したダウンロードを削除」を「しない」か「終了時」にするのがおすすめです）';
  }
  showResult('jdUrl', text, 'ok');
});

action($('inbox-test'), async () => {
  if ((await saves.get('inboxUrl')) === false) return;
  const checked = checkInboxUrl(fieldOf('inboxUrl').value);
  if (!checked.ok || !checked.url) {
    showResult('inboxUrl', checked.ok ? '接続先が空なので、受け取りません' : checked.error, checked.ok ? 'muted' : 'ng');
    return;
  }
  showResult('inboxUrl', '確認中…', 'muted');
  if (await pingInbox(checked.url)) showResult('inboxUrl', '接続できました。1分ごとに受け取ります', 'ok');
  else showResult('inboxUrl', '接続できません。受け口が動いているか確かめてください', 'ng');
});

// ---------- 自己診断・書き出しと読み込み ----------
setupToolsView({ action, onError: showError, onSettingsReplaced: loadSettings });

// ---------- 起動時 ----------
void loadSettings();
void refreshLinkex();
// 容量・転送量は1分ごとに取り直す（画面が見えているときだけ）。Linkex でログインし直して戻ってきたときも、すぐ取り直す
const refreshIfVisible = () => {
  if (document.visibilityState === 'visible') void refreshLinkex();
};
setInterval(refreshIfVisible, 60_000);
document.addEventListener('visibilitychange', refreshIfVisible);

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
    note.textContent = '';
    removeShown.hidden = true;
    return;
  }
  const { total, hits } = searchHashes(hashRecords, query, HASH_HITS_LIMIT);
  shownHashes = hits.map((h) => h.hash);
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

watchHashes(showHashCount);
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
