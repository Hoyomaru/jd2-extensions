import { browser } from 'wxt/browser';
import { contentIdFromUrl, isContentId, nameFromTitle, parseGofileList } from '@/utils/gofile';
import {
  DEFAULTS,
  RETRY_MAX,
  withinRetention,
  openResultText,
  type LogEntry,
  type OpenListResult,
  type Progress,
  type QueueStatus,
  type ScanResult,
  type Settings,
  type Status,
} from '@/utils/settings';
import { confirmTwice } from '@/utils/confirm-twice';
import {
  ago,
  type Notice,
  parseSendList,
  priorSends,
  type SendListReply,
  type SendReply,
  sendListText,
  unsentUrlCount,
  validHistory,
  validUnsent,
} from '@/utils/cnl';
import { collectLinks } from '@/utils/collect-links';
import { DROP_TEXT, type DroppedRecord, PENDING_LABELS, type PendingRecord, watchUrl } from '@/utils/jd2';
import { contentKey, createSites, GOFILE_SITE, nameFromPageTitle, type PluginPatterns, siteOrigins } from '@/utils/sites';

type SwitchKey = 'autoNotFound' | 'autoDedupe' | 'autoRetry' | 'autoDone';
const SWITCHES: SwitchKey[] = ['autoNotFound', 'autoDedupe', 'autoRetry', 'autoDone'];
const REASON: Record<string, string> = { notFound: '不存在', duplicate: '重複', done: '済み', sent: '送信' };
// アイコン（Lucide の rotate-cw と x。ISC License）
const REOPEN_ICON =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>';
const REMOVE_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

// id の要素を取る。HTML にない id を書いたら、すぐ気づけるよう例外にする
function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} がありません`);
  return el as T;
}
const button = (id: string) => $<HTMLButtonElement>(id);

type Filter = 'all' | LogEntry['reason'];
let filter: Filter = 'all';
let log: LogEntry[] = [];
let retentionDays = DEFAULTS.retentionDays;

// 削除処理（1時間ごと）を待たずに、期限切れは表示から外す
const setLog = (entries: LogEntry[]) => {
  log = withinRetention(entries, retentionDays);
};

// ---- 時刻表示 ----
function relTime(at: number): string {
  const s = Math.floor((Date.now() - at) / 1000);
  if (s < 60) return 'たった今';
  if (s < 3600) return `${Math.floor(s / 60)}分前`;
  if (s < 86400) return `${Math.floor(s / 3600)}時間前`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}日前`;
  return new Date(at).toLocaleDateString();
}

// ---- 現在の状況 ----
let gofileTabs = 0;
async function refreshStatus(): Promise<void> {
  const st = (await browser.runtime.sendMessage({ type: 'status' }).catch(() => null)) as Status | null;
  if (!st) return;
  $('statTotal').textContent = st.total ? `Gofile のタブ ${st.total}` : 'Gofile のタブは開いていません';
  $('statDetail').textContent = [
    st.duplicates && `重複 ${st.duplicates}`,
    st.sleeping && `未読み込み ${st.sleeping}`,
    st.retrying && `再試行待ち ${st.retrying}`,
  ]
    .filter(Boolean)
    .join('・');
  gofileTabs = st.total;
  const again = button('retryGaveUp');
  again.hidden = !st.gaveUp;
  again.textContent = `再試行を中止した ${st.gaveUp} タブをもう一度試す`;
  passwordTabs = st.passwordTabs || [];
  const pw = button('gotoPassword');
  pw.hidden = !passwordTabs.length;
  pw.textContent =
    passwordTabs.length > 1 ? `パスワード待ちの ${passwordTabs.length} タブへ順に移る` : 'パスワード待ちのタブへ移る';
  showProgress(st.scan);
  showQueue(st.queue);
}

// ---- JD2 待ち ----
// 待っているコンテンツの一覧（確かめられなかったもの・失敗を上、あとは送った順）と、見届けずに済みにした数。
// 書くのは background の done.ts。1 件ずつの「もう一度送る・済みにする・消す」も background に頼む
// Gofile は ID のまま、ほかのサイトは https:// を除いた URL で見せる
const shortId = (id: string) => id.replace(/^https?:\/\/(www\.)?/, '');
interface JdRow {
  id: string;
  // 「確かめられなかった」の一覧のものか（待ちの一覧と分けて持つ）
  dropped: boolean;
  name?: string;
  // JD2 での様子。手当てが要るもの（tone がある）だけ札にし、ほかは補足の行に書く
  state: string;
  tone: '' | 'warn' | 'danger';
  meta: string;
  // 手を付けたほうがよいもの（もう一度送る・済みにするを出す）
  trouble: boolean;
}
interface JdRowView {
  li: HTMLLIElement;
  // 様子の表示（札と補足の行）を今のものにする
  show: (row: JdRow) => void;
}
function jdRow({ id, name, trouble }: JdRow): JdRowView {
  const li = document.createElement('li');
  li.className = 'item';
  const label = document.createElement('span');
  const info = document.createElement('div');
  info.className = 'info';
  const nameEl = document.createElement('div');
  nameEl.className = 'name';
  const link = document.createElement('a');
  link.href = watchUrl(id);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = name ?? shortId(id);
  nameEl.append(link);
  const metaEl = document.createElement('div');
  metaEl.className = 'meta';
  info.append(nameEl, metaEl);

  const act = (text: string, title: string, confirm?: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ghost';
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', `${name ?? id}：${text}`);
    if (confirm) b.dataset.confirm = confirm;
    return b;
  };
  const actions = document.createElement('div');
  actions.className = 'jd-actions';
  if (trouble) {
    const again = act('もう一度送る', '前と同じ保存先へ、JD2 にもう一度送ります');
    again.addEventListener('click', () => void sendAgain(id, again));
    const done = act(
      '済みにする',
      '落とし終えているのを自分で確かめた時に押します。また開いたら閉じるようになります',
      'もう一度で済み',
    );
    confirmTwice(done, () => browser.runtime.sendMessage({ type: 'jdMarkDone', id }).catch(() => {}));
    // Gofile のほかのタブは閉じないので、「済み」はない
    actions.append(again, ...(isContentId(id) ? [done] : []));
  }
  const forget = act('消す', '済みにせずに、この一覧から消します（JD2 のダウンロードはそのまま続きます）', 'もう一度で消す');
  forget.classList.add('danger-text');
  confirmTwice(forget, () => browser.runtime.sendMessage({ type: 'jdForget', id }).catch(() => {}));
  actions.append(forget);
  if (trouble) info.append(actions);
  li.append(info);
  if (!trouble) li.append(actions);

  const show = ({ state, tone, meta }: JdRow) => {
    label.className = `tag ${tone}`;
    label.textContent = state;
    if (tone) li.prepend(label);
    else label.remove();
    metaEl.textContent = [...(name ? [shortId(id)] : []), ...(tone ? [] : [state]), meta].join(' · ');
    metaEl.title = metaEl.textContent;
  };
  return { li, show };
}

// 一覧を今の中身に合わせる。裏の見張りが様子を書き換えるたびに作り直すと、1 回押した「消す」などの確認待ちと
// フォーカスが元に戻ってしまうので、名前と押せるボタンが同じ行は使い回し、様子の表示だけを変える
const jdRows = new Map<string, JdRowView>();
const jdRowKey = ({ id, name, trouble, dropped }: JdRow) => JSON.stringify([id, name, trouble, dropped]);
function showJdRows(rows: JdRow[]): void {
  const list = $('jdList');
  const keys = new Set(rows.map(jdRowKey));
  for (const [key, view] of jdRows) {
    if (keys.has(key)) continue;
    view.li.remove();
    jdRows.delete(key);
  }
  rows.forEach((row, i) => {
    const key = jdRowKey(row);
    const view = jdRows.get(key) ?? jdRow(row);
    jdRows.set(key, view);
    view.show(row);
    // 動かすとフォーカスが外れるので、場所が違う時だけ入れ直す
    if (list.children[i] !== view.li) list.insertBefore(view.li, list.children[i] ?? null);
  });
}

async function sendAgain(id: string, b: HTMLButtonElement): Promise<void> {
  const result = $('jdResult');
  b.disabled = true;
  result.textContent = '送っています…（JD2 に確認が出たら「許可」を押してください）';
  const r = (await browser.runtime.sendMessage({ type: 'jdSendAgain', id }).catch(() => null)) as SendReply | null;
  b.disabled = false;
  result.textContent = !r
    ? '送れませんでした（応答がありません）。拡張機能を再読み込みしてから、もう一度試してください'
    : 'error' in r
      ? `送れませんでした: ${r.error}`
      : 'queued' in r
        ? 'JD2 に接続できないため、未送信として取っておきました'
        : 'JD2 へ送りました';
}

async function renderPending(): Promise<void> {
  const [{ jdPending = {}, jdDropped = {}, unwatched = 0 }, { jdApiUrl }] = await Promise.all([
    browser.storage.local.get(['jdPending', 'jdDropped', 'unwatched']) as Promise<{
      jdPending?: PendingRecord;
      jdDropped?: DroppedRecord;
      unwatched?: number;
    }>,
    browser.storage.sync.get({ jdApiUrl: DEFAULTS.jdApiUrl }) as Promise<{ jdApiUrl: string }>,
  ]);
  // 接続先が空なら、見届けない設定にしてあるので出さない
  $('unwatched').hidden = !unwatched || !jdApiUrl;
  $('unwatchedText').textContent = `JD2 につながらず、${unwatched} 件を見届けずに「済み」にしました`;

  const entries = Object.entries(jdPending);
  const failed = entries.filter(([, e]) => e.state === 'failed').length;
  const dropped = Object.entries(jdDropped).sort(([, a], [, b]) => b.at - a.at);
  $('jdBox').hidden = !entries.length && !dropped.length;
  $('jdPending').textContent = [
    ...(entries.length
      ? [`JD2 で落とし終えるのを待っている ${entries.length} 件${failed ? `（失敗あり ${failed} 件）` : ''}`]
      : []),
    ...(dropped.length ? [`確かめられなかった ${dropped.length} 件`] : []),
  ].join('・');
  entries.sort(([, a], [, b]) => Number(b.state === 'failed') - Number(a.state === 'failed') || a.sentAt - b.sentAt);
  showJdRows([
    ...dropped.map(
      ([id, e]): JdRow => ({
        id,
        dropped: true,
        ...(e.name ? { name: e.name } : {}),
        state: '未確認',
        tone: 'danger',
        meta: `${relTime(e.at)} · ${DROP_TEXT[e.why] ?? ''}`,
        trouble: true,
      }),
    ),
    ...entries.map(
      ([id, e]): JdRow => ({
        id,
        dropped: false,
        ...(e.name ? { name: e.name } : {}),
        state: PENDING_LABELS[e.state ?? 'looking'],
        tone: e.state === 'failed' ? 'danger' : e.state === 'held' ? 'warn' : '',
        meta: `${relTime(e.resentAt ?? e.sentAt)}に送信`,
        trouble: e.state === 'failed',
      }),
    ),
  ]);
}

// ---- JD2 の対応サイト ----
// 一覧は background が JD2 から取って storage に残している。読めるまでは Gofile と Bunkr だけ
let sites = createSites({});
async function loadSites(): Promise<void> {
  const { jdPlugins } = (await browser.storage.local.get('jdPlugins')) as { jdPlugins?: PluginPatterns };
  sites = createSites(jdPlugins ?? {});
}

// ---- 今見ているページ（Gofile のほかの対応サイトの時だけ出す）----
// タブの URL は、ポップアップを開いた時の activeTab で見える
async function renderPage(): Promise<void> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const page = sites.match(tab?.url);
  if (!page || page.direct || page.site === GOFILE_SITE || !tab?.url) return;
  const { site, url } = page;
  const [{ sendHistory }, { buttonHidden }, allowed] = await Promise.all([
    browser.storage.local.get('sendHistory') as Promise<{ sendHistory?: unknown }>,
    browser.storage.sync.get({ buttonHidden: DEFAULTS.buttonHidden }) as Promise<{ buttonHidden: string[] }>,
    browser.permissions.contains({ origins: siteOrigins([], tab.url) }).catch(() => false),
  ]);
  const keyOf = (u: string) => {
    const m = sites.match(u);
    return m ? contentKey(m) : u;
  };
  const showMeta = (at?: number) => {
    $('pageMeta').textContent = at ? `${site} · 送信済み（${ago(at)}）` : site;
  };
  $('pageName').textContent = nameFromPageTitle(tab.title, site) ?? shortId(page.id);
  $('pageName').title = url;
  showMeta(priorSends([url], validHistory(sendHistory), keyOf)[0]?.at);
  $('pageCard').hidden = false;
  // このページを送るボタンだけを目立たせる
  button('scan').classList.remove('primary');
  renderLog(); // 履歴の初めの件数を減らす

  const send = button('pageSend');
  let prior: 'ask' | 'send' = 'ask';
  send.addEventListener('click', async () => {
    send.disabled = true;
    $('pageResult').textContent = 'JD2 へ送っています…（初めて送る時は、JD2 に出る確認で「許可」を押してください）';
    const msg = { type: 'sendPage', url, prior, ...(tab.id == null ? {} : { tabId: tab.id }) };
    const r = (await browser.runtime.sendMessage(msg).catch(() => null)) as SendListReply | null;
    send.disabled = false;
    const ask = !!r && 'ask' in r;
    prior = ask ? 'send' : 'ask';
    send.textContent = ask ? 'もう一度送る' : 'JD2 へ送る';
    $('pageResult').textContent = ask ? '前に JD2 へ送っています。もう一度送る時は、ボタンを押してください' : sendListText(r);
    if (r && 'sent' in r && r.sent && !r.queued) showMeta(Date.now());
  });

  const sw = $<HTMLInputElement>('pageButton');
  sw.checked = allowed && !buttonHidden.includes(site);
  sw.addEventListener('change', async () => {
    const on = sw.checked;
    const saved = browser.runtime.sendMessage({ type: 'setButton', site, on }).catch(() => {});
    // 許可を聞く画面が出るとポップアップは閉じることがある。続き（ボタンを出す）は、許可されたのを見て background がする
    if (on && !(await browser.permissions.request({ origins: siteOrigins(sites.domains(site), tab.url) }).catch(() => false))) {
      sw.checked = false;
      $('pageResult').textContent = '許可がないので、ボタンは出しません';
    }
    await saved;
  });
}

// ---- 未送信（JD2 につながらずに取っておいたもの）----
async function renderUnsent(): Promise<void> {
  const { unsent } = (await browser.storage.local.get('unsent')) as { unsent?: unknown };
  const { list } = validUnsent(unsent);
  const failed = unsentUrlCount(list.filter((e) => e.failed));
  $('unsent').hidden = !list.length;
  $('unsentText').textContent = `未送信 ${unsentUrlCount(list)} 件${failed ? `（JD2 が受け付けなかった ${failed} 件）` : ''}`;
  $('unsentText').title = list.flatMap((e) => (e.failed ? [`${e.failed.message}\n${e.urls.join('\n')}`] : e.urls)).join('\n');
}
button('unsentResend').addEventListener('click', async () => {
  const b = button('unsentResend');
  b.disabled = true;
  const r = (await browser.runtime.sendMessage({ type: 'resendUnsent' }).catch(() => null)) as Notice | null;
  b.disabled = false;
  $('result').textContent = r?.message ?? '';
});
confirmTwice(button('unsentClear'), () => {
  browser.runtime.sendMessage({ type: 'clearUnsent' }).catch(() => {});
});

// ---- 待ち行列 ----
// 残りがある間だけ出す。状態：開いています（処理中）・待っています（上限に達した）・一時停止中
let queuePaused = false;
// 「開いています」から「待っています」に変わる時は storage が変わらない（タブの数で決まる）ので、
// 残りがある間は QUEUE_POLL ごとに状況を取り直す
const QUEUE_POLL = 2_000;
let queuePoll: ReturnType<typeof setInterval> | undefined;
function showQueue(q: QueueStatus | undefined): void {
  const box = $('queue');
  box.hidden = !q?.remaining;
  if (!q?.remaining) {
    clearInterval(queuePoll);
    queuePoll = undefined;
  } else queuePoll ??= setInterval(refreshStatus, QUEUE_POLL);
  if (!q?.remaining) return;
  queuePaused = q.paused;
  $('queueState').textContent = q.paused ? '一時停止中' : q.waiting ? '待っています' : '開いています';
  const text = $('queueText');
  text.textContent = `残り ${q.remaining} 件${q.limit ? ` · 上限 ${q.limit} タブ` : ''}`;
  text.title = q.paused
    ? '「再開」を押すと続きを開きます（ブラウザを起動し直した時も、ここで止まります）'
    : q.waiting
      ? `開いている Gofile のタブが ${q.limit} 個あるので、閉じたら次を開きます`
      : '約1.5秒ずつ間隔をあけて、後ろで開いています（ポップアップを閉じても続きます）';
  button('queueToggle').textContent = q.paused ? '再開' : '一時停止';
}

function showProgress(scan: Progress | null): void {
  button('scan').disabled = !!scan || !gofileTabs;
  button('scan').textContent = scan ? '整理中…' : '今すぐ整理';
  $('progress').hidden = !scan;
  $('result').hidden = !!scan;
  if (!scan) return;
  const fill = $('progressFill');
  const bar = $('progressBar');
  if (!scan.total) {
    fill.classList.add('indeterminate');
    fill.style.width = '';
    bar.removeAttribute('aria-valuenow');
    $('progressText').textContent = '準備中…（重複を整理しています）';
  } else {
    const pct = Math.round((scan.done / scan.total) * 100);
    fill.classList.remove('indeterminate');
    fill.style.width = `${pct}%`;
    bar.setAttribute('aria-valuenow', String(pct));
    $('progressText').textContent = `${scan.done} / ${scan.total} タブを確認済み（未読み込みのタブは読み込み直して確認します）`;
  }
}

function showResult(r: ScanResult | undefined): void {
  if (!r) {
    $('result').textContent = '';
    return;
  }
  if (r.error !== undefined) {
    $('result').textContent =
      `前回の整理（${relTime(r.at)}）は途中で失敗しました（${r.error}）。拡張機能を再読み込みしてから、もう一度試してください。`;
    return;
  }
  let text =
    `前回の整理（${relTime(r.at)}）：重複 ${r.duplicates} 件・不存在 ${r.notFound} 件` +
    `${r.done ? `・済み ${r.done} 件` : ''}を閉じました`;
  if (r.unchecked) text += `。確認できなかった ${r.unchecked} 件はそのままです`;
  $('result').textContent = text;
}

// ---- 履歴 ----
// 不存在タブのタイトルは "Content not found · Gofile" なので、意味のある時だけ表示する
const displayName = (e: LogEntry) => nameFromTitle(e.title);
// 初めに出す件数。残りは「ほか ○ 件を表示」を押すと出す（ポップアップをたたんだ形で 600px に収めるため。
// 今見ているページの欄が出ている間は、その分だけ減らす）。残りが 1 件なら、ボタンの代わりにそのまま出す
let showAllLog = false;
function firstCount(total: number): number {
  const first = $('pageCard').hidden ? 5 : 3;
  return showAllLog || total <= first + 1 ? total : first;
}

function renderLog(): void {
  const counts: Record<string, number> = { all: log.length };
  for (const e of log) counts[e.reason] = (counts[e.reason] ?? 0) + 1;
  // 絞り込みは、理由が 2 つ以上ある時だけ出す。0 件の札は出さない（選んでいるものは残す）
  $('logFilters').hidden = Object.keys(counts).length <= 2 && filter === 'all';
  for (const chip of document.querySelectorAll<HTMLButtonElement>('#logFilters .chip')) {
    const key = chip.dataset.filter ?? 'all';
    const n = counts[key] ?? 0;
    chip.hidden = !n && key !== filter && key !== 'all';
    const label = chip.querySelector('.n');
    if (label) label.textContent = String(n);
  }

  const items = visibleEntries();
  $('logActions').hidden = !log.length;
  button('reopenAll').disabled = !items.length;
  const shown = items.slice(0, firstCount(items.length));
  const more = button('logMore');
  more.hidden = shown.length === items.length;
  more.textContent = `ほか ${items.length - shown.length} 件を表示`;

  const ul = $('log');
  ul.textContent = '';
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = log.length ? 'この条件の履歴はありません' : 'まだ閉じたタブはありません';
    ul.append(li);
    return;
  }
  for (const e of shown) {
    const id = e.contentId || contentIdFromUrl(e.url) || e.url;
    const name = displayName(e);

    const li = document.createElement('li');
    li.className = 'item';
    // 行全体を押すと開き直す
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reopen';
    btn.innerHTML = REOPEN_ICON;
    btn.title = `開き直す（同じタブが開いていればそこへ移動）\n${e.url}`;
    btn.addEventListener('click', () => reopen([e], true));

    const info = document.createElement('span');
    info.className = 'info';
    const nameEl = document.createElement('span');
    nameEl.className = 'name';
    nameEl.textContent = name || id;
    const meta = document.createElement('span');
    meta.className = 'meta';
    // 30 秒ごとに時刻の文字だけを書き換えられるよう、前に付ける文と時刻を持たせておく（refreshTimes）
    meta.dataset.prefix = `${name ? `${id} · ` : ''}${REASON[e.reason] || e.reason} · `;
    meta.dataset.at = String(e.at);
    meta.textContent = meta.dataset.prefix + relTime(e.at);
    info.append(nameEl, meta);

    btn.prepend(info);
    li.append(btn);
    ul.append(li);
  }
}

const visibleEntries = () => (filter === 'all' ? log : log.filter((e) => e.reason === filter));

// 「○分前」の表示を新しくする。一覧を作り直すと、行にあてていたフォーカスが外れるので、
// 保存期間を過ぎて外れる履歴がある時だけ作り直し、それ以外は時刻の文字だけを書き換える
function refreshTimes(): void {
  const before = log.length;
  setLog(log);
  if (log.length !== before) {
    renderLog();
    return;
  }
  for (const meta of document.querySelectorAll<HTMLElement>('#log .meta')) {
    meta.textContent = (meta.dataset.prefix ?? '') + relTime(Number(meta.dataset.at));
  }
}

// 開き直す。実際の処理は background が行う（行を押すとすぐ開いてそのタブへ移る。
// 「すべて開く」は待ち行列に入れ、間隔をあけて後ろで開く。ポップアップを閉じても続く）。
const reopen = (entries: LogEntry[], focus: boolean) =>
  browser.runtime.sendMessage({ type: 'reopen', entries, focus }).catch(() => {});

// ---- 自動処理の1行まとめ（たたんだ時に見える） ----
const SWITCH_LABELS: Record<SwitchKey, string> = {
  autoNotFound: '不存在',
  autoDedupe: '重複',
  autoRetry: '再試行',
  autoDone: '済み',
};
function renderAutoSummary(): void {
  const on = SWITCHES.filter((k) => $<HTMLInputElement>(k).checked).map((k) => SWITCH_LABELS[k]);
  $('autoSummary').textContent =
    on.length === SWITCHES.length ? 'すべてオン' : on.length ? `${on.join('・')}だけオン` : 'すべてオフ';
}

// ---- 初期化 ----
async function init(): Promise<void> {
  // 回数は utils/settings.ts の RETRY_MAX に合わせる（HTML の文は読み込み前の仮の表示）
  $('retryDesc').textContent = `間隔をあけて最大 ${RETRY_MAX} 回まで`;
  const s = (await browser.storage.sync.get(DEFAULTS)) as Settings;
  for (const key of SWITCHES) {
    const sw = $<HTMLInputElement>(key);
    sw.checked = s[key];
    sw.addEventListener('change', () => {
      browser.storage.sync.set({ [key]: sw.checked });
      renderAutoSummary();
    });
  }
  // 保存期間は設定の画面で変える。ここでは期限切れの履歴を表示から外すのに使う
  retentionDays = Number(s.retentionDays);
  renderAutoSummary();
  // 待ち行列から同時に開いておく Gofile タブの上限（URL をまとめて開く欄）
  const limit = $<HTMLSelectElement>('openLimit');
  limit.value = String(s.openLimit);
  if (limit.selectedIndex < 0) limit.value = '0';
  limit.addEventListener('change', () => {
    browser.storage.sync.set({ openLimit: Number(limit.value) });
  });

  const data = (await browser.storage.local.get(['log', 'lastScan'])) as { log?: LogEntry[]; lastScan?: ScanResult };
  setLog(data.log || []);
  renderLog();
  showResult(data.lastScan);
  refreshStatus();
  renderPending();
  renderUnsent();
  await loadSites();
  await renderPage();
  renderOpenCount();

  // 自動クローズや整理で履歴が変わった時、再試行の状況が変わった時に表示を更新
  browser.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'session' && (changes.retry || changes.password)) {
      refreshStatus();
      return;
    }
    if (area === 'sync' && changes.openLimit) {
      $<HTMLSelectElement>('openLimit').value = String(changes.openLimit.newValue ?? DEFAULTS.openLimit);
      refreshStatus();
    }
    if (area === 'sync' && changes.retentionDays) {
      retentionDays = Number(changes.retentionDays.newValue ?? DEFAULTS.retentionDays);
      const d = (await browser.storage.local.get('log')) as { log?: LogEntry[] };
      setLog(d.log || []);
      renderLog();
      return;
    }
    if (area !== 'local') return;
    if (changes.log) {
      setLog((changes.log.newValue as LogEntry[] | undefined) || []);
      renderLog();
      refreshStatus();
    }
    if (changes.lastScan) showResult(changes.lastScan.newValue as ScanResult | undefined);
    if (changes.openQueue) refreshStatus();
    if (changes.jdPending || changes.jdDropped || changes.unwatched) renderPending();
    if (changes.unsent) renderUnsent();
    if (changes.jdPlugins) loadSites().then(renderOpenCount);
  });

  browser.runtime.onMessage.addListener((msg: { type?: string; scan?: Progress | null }) => {
    if (msg?.type === 'progress') {
      showProgress(msg.scan ?? null);
      if (!msg.scan) refreshStatus();
    }
  });

  // 「○分前」の表示を更新
  setInterval(() => {
    refreshTimes();
    browser.storage.local.get('lastScan').then((d) => showResult((d as { lastScan?: ScanResult }).lastScan));
  }, 30_000);
}

// ---- たたんだ欄（自動処理・URL を送る・まとめて開く・JD2 待ち）----
// 開くのは一度に 1 つだけにする（1 つを開くとほかを閉じる）。長くなった分は、ポップアップ全体がスクロールする。
// 開き具合は覚えておき、ポップアップを開き直しても同じ形で出す。
// 覚えておけなくても（プライベートウィンドウなど）動きは変わらないので、失敗は無視する
const PANELS = ['auto', 'openBox', 'jdBox'];
for (const id of PANELS) {
  const box = $<HTMLDetailsElement>(id);
  const key = `open:${id}`;
  box.addEventListener('toggle', () => {
    if (box.open) for (const other of PANELS) if (other !== id) $<HTMLDetailsElement>(other).open = false;
    try {
      localStorage.setItem(key, box.open ? '1' : '0');
    } catch {
      /* 覚えられなくてもよい */
    }
  });
}
try {
  const remembered = PANELS.find((id) => localStorage.getItem(`open:${id}`) === '1');
  if (remembered) $<HTMLDetailsElement>(remembered).open = true;
} catch {
  /* 覚えていない形で出す */
}

button('logMore').addEventListener('click', () => {
  // ボタンが消えるので、続きの最初の行へフォーカスを移す
  const next = firstCount(visibleEntries().length);
  showAllLog = true;
  renderLog();
  document.querySelectorAll<HTMLButtonElement>('#log .reopen')[next]?.focus({ preventScroll: true });
});
document.querySelectorAll<HTMLButtonElement>('#logFilters .chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    filter = (chip.dataset.filter ?? 'all') as Filter;
    document.querySelectorAll('#logFilters .chip').forEach((c) => {
      c.classList.toggle('active', c === chip);
      c.setAttribute('aria-pressed', String(c === chip));
    });
    renderLog();
  });
});

button('scan').addEventListener('click', async () => {
  showProgress({ done: 0, total: 0 });
  // background はすぐに応答する。進捗は progress メッセージ、結果は lastScan の変化で届く
  const r = await browser.runtime.sendMessage({ type: 'scanAll' }).catch(() => null);
  if (!r) {
    showProgress(null);
    $('result').textContent =
      '整理を始められませんでした（応答がありません）。拡張機能を再読み込みしてから、もう一度試してください。';
    return;
  }
  refreshStatus();
});

// 再試行を中止したタブの回数を数え直して、間隔をあけて再読み込みしてもらう。
// 押すとすぐに中止の印が消えるので、ボタンは storage の変化で隠れる
button('retryGaveUp').addEventListener('click', async () => {
  const btn = button('retryGaveUp');
  btn.disabled = true;
  await browser.runtime.sendMessage({ type: 'retryGaveUp' }).catch(() => null);
  btn.disabled = false;
  refreshStatus();
});

button('reopenAll').addEventListener('click', () => reopen(visibleEntries(), false));

// パスワード待ちのタブへ移る。押すたびに次のタブへ（ポップアップは開いたまま）
let passwordTabs: number[] = [];
let passwordIndex = 0;
button('gotoPassword').addEventListener('click', () => {
  if (!passwordTabs.length) return;
  const tabId = passwordTabs[passwordIndex++ % passwordTabs.length];
  browser.runtime.sendMessage({ type: 'focusTab', tabId }).catch(() => {});
});

// ---- URL を送る・まとめて開く ----
// OPEN_CONFIRM 件を超える時は、2 回押して確定する（1 回目で件数を見せる）
const OPEN_CONFIRM = 30;
const openText = $<HTMLTextAreaElement>('openText');
const openGo = button('openGo');
const sendGo = button('sendGo');
let sending = false;
let openArmed: ReturnType<typeof setTimeout> | null = null;

// 欄の URL のサイト。2 つ以上ある時だけ、押すとそのサイトの分を外せる札を出す
const siteOf = (url: string) => (contentIdFromUrl(url) ? GOFILE_SITE : (sites.match(url)?.site ?? ''));
function renderSiteChips(urls: string[]): void {
  const counts = new Map<string, number>();
  for (const u of urls) counts.set(siteOf(u), (counts.get(siteOf(u)) ?? 0) + 1);
  const box = $('siteChips');
  box.hidden = counts.size < 2;
  box.replaceChildren(
    ...[...counts].map(([site, n]) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      const label = site === 'http links' ? 'ファイル' : site;
      chip.textContent = `${label} ${n}`;
      chip.insertAdjacentHTML('beforeend', REMOVE_ICON);
      chip.title = `${label} の ${n} 件を欄から外す`;
      chip.addEventListener('click', () => {
        openText.value = urls.filter((u) => siteOf(u) !== site).join('\n');
        renderOpenCount();
      });
      return chip;
    }),
  );
}
function disarmOpen(): void {
  if (openArmed) clearTimeout(openArmed);
  openArmed = null;
  openGo.classList.remove('armed');
  openGo.textContent = '開く';
}
function renderOpenCount(): void {
  disarmOpen();
  // 開くのは Gofile だけ。ほかのサイトは送るだけなので、数を分けて出す
  const gofile = parseGofileList(openText.value).urls.length;
  const { urls, skipped } = parseSendList(openText.value, { bareIds: 'digit', sites });
  const others = urls.filter((u) => siteOf(u) !== GOFILE_SITE).length;
  renderSiteChips(urls);
  openGo.disabled = !gofile || sending;
  sendGo.disabled = !urls.length || sending;
  $('sendAsk').hidden = true;
  $('openCount').textContent =
    urls.length || skipped
      ? `${urls.length} 件${others && gofile ? `（うち Gofile ${gofile}）` : ''}${skipped ? `・読み取れない行 ${skipped}` : ''}`
      : '';
}
openText.addEventListener('input', () => {
  $('openResult').textContent = '';
  renderOpenCount();
});
openGo.addEventListener('click', async () => {
  const text = openText.value;
  const n = parseGofileList(text).urls.length;
  if (n > OPEN_CONFIRM && !openArmed) {
    openGo.textContent = `もう一度押すと ${n} 件開きます`;
    openGo.classList.add('armed');
    openArmed = setTimeout(disarmOpen, 4000);
    return;
  }
  disarmOpen();
  // 開くのは Gofile だけ。ほかのサイトの URL は欄に残す（続けて「JD2 へ送る」を押せるように）
  const isGofile = (line: string) => parseGofileList(line).urls.length > 0;
  const list = text
    .split('\n')
    .filter((line) => isGofile(line) || !sites.find(line).length)
    .join('\n');
  const r = (await browser.runtime.sendMessage({ type: 'openList', text: list }).catch(() => null)) as OpenListResult | null;
  $('openResult').textContent = openResultText(r);
  if (r && !('error' in r)) {
    openText.value = sites
      .find(text)
      .map((f) => f.url)
      .join('\n');
    renderOpenCount();
  }
  refreshStatus();
});

// JD2 へ送る（タブは開かない）。前に送ったものが含まれていれば、送る前に選んでもらう
async function sendUrls(prior: 'ask' | 'skip' | 'send'): Promise<void> {
  if (sending) return;
  const text = openText.value;
  sending = true;
  openText.disabled = true;
  renderOpenCount();
  $('openResult').textContent = 'JD2 へ送っています…（初めて送る時は、JD2 に出る確認で「許可」を押してください）';
  const r = (await browser.runtime.sendMessage({ type: 'sendList', text, prior }).catch(() => null)) as SendListReply | null;
  sending = false;
  openText.disabled = false;
  if (r && 'sent' in r && (r.sent || r.skipped)) openText.value = '';
  renderOpenCount();
  $('openResult').textContent = sendListText(r);
  if (r && 'ask' in r) {
    const fresh = r.ask.total - r.ask.prior;
    button('sendFresh').hidden = !fresh;
    button('sendFresh').textContent = `前に送っていない ${fresh} 件だけ送る`;
    button('sendAll').textContent = fresh ? `${r.ask.total} 件すべて送る` : 'もう一度送る';
    $('sendAsk').hidden = false;
  }
  refreshStatus();
}
sendGo.addEventListener('click', () => sendUrls('ask'));
button('sendFresh').addEventListener('click', () => sendUrls('skip'));
button('sendAll').addEventListener('click', () => sendUrls('send'));

// このページから集める：今見ているページの、Gofile と JD2 の対応サイトのリンクを拾い、欄の後ろに足す（activeTab。ポップアップを開いた時に使える）。
// 対応サイトのページでは、同じサイトのリンクは拾わない（アルバムの中のファイルや関連ページまで入るため。そのページは上の欄から送る）。
// ファイルを直接指すリンク（画像など）も、ページの部品まで入るので拾わない
button('collect').addEventListener('click', async () => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const res =
    tab?.id != null
      ? await browser.scripting.executeScript({ target: { tabId: tab.id }, func: collectLinks, args: ['page'] }).catch(() => null)
      : null;
  if (!res) {
    $('openResult').textContent = 'このページは読み取れません（ブラウザの設定画面などは対象外です）';
    return;
  }
  const own = sites.match(tab?.url)?.site;
  const urls = parseSendList(res[0]?.result, { bareIds: 'none', sites }).urls.filter((u) => {
    if (contentIdFromUrl(u)) return true;
    const m = sites.match(u);
    return !!m && !m.direct && m.site !== own;
  });
  const already = new Set(parseSendList(openText.value, { bareIds: 'digit', sites }).urls);
  const add = urls.filter((u) => !already.has(u));
  if (add.length) openText.value = [openText.value.trim(), ...add].filter(Boolean).join('\n');
  renderOpenCount();
  $('openResult').textContent = !urls.length
    ? `このページに、${own && own !== GOFILE_SITE ? 'ほかの' : ''}対応サイトのリンクは見つかりませんでした`
    : add.length
      ? `${add.length} 件のリンクを欄に入れました`
      : 'このページのリンクは、もう欄に入っています';
});

// 待ち行列の一時停止・再開・中止（background が storage を書き換え、その変化で表示が変わる）
button('queueToggle').addEventListener('click', () => {
  browser.runtime.sendMessage({ type: queuePaused ? 'queueResume' : 'queuePause' }).catch(() => {});
});
confirmTwice(button('queueClear'), () => {
  browser.runtime.sendMessage({ type: 'queueClear' }).catch(() => {});
});

// 履歴の書き込みは background が 1 本の列で行うので、消すのも background に頼む（storage を直接書かない）
confirmTwice(button('clear'), () => {
  browser.runtime.sendMessage({ type: 'clearLog' }).catch(() => {});
});

// ---- 設定の画面 ----
// 履歴の保存期間と、済みの記録の書き出し・読み込み・消去はタブで開く設定の画面にある
// （ファイルを選ぶ間にポップアップが閉じることがあり、ポップアップの高さにも収まらないため）
const openOptions = () => {
  browser.runtime.openOptionsPage().catch(() => {});
};
button('openOptions').addEventListener('click', openOptions);
button('unwatchedOptions').addEventListener('click', openOptions);

init();
