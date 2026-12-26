/**
 * 専用ページの「Linkexのアカウント」の一覧と、概要の上部に出すアカウントの注意。
 * 一覧は Linkex Web版に覚えさせてあるもの（読むだけ）。拡張機能で選べるのは、切り替えに使うかどうかだけ。
 */
import {
  combinedTraffic,
  EXPIRY_WARN_MS,
  expiresAt,
  type AccountRecord,
  type AccountWarning,
  type LinkexAccount,
} from '../shared/accounts';
import { parseAccountCsv } from '../shared/account-import';
import { formatBytes } from '../shared/files';
import { send, type AccountsView } from '../shared/messages';
import { errorText } from '../shared/error-text';
import { el } from '../ui/dom';
import { icon } from '../ui/icon';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const HOUR = 60 * 60 * 1000;

function when(at: number): string {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 残り転送量と、それを確かめた日時。今のアカウントは /traffic の値、ほかは記録のうち新しいほう */
function trafficText(
  a: LinkexAccount,
  rec: AccountRecord | undefined,
  current: { used: number; total: number } | null,
): { left: string; at: string } {
  if (rec?.exhaustedAt !== undefined) return { left: '尽きた', at: when(rec.exhaustedAt) };
  const left = (used: number, total: number) => `${formatBytes(Math.max(0, total - used))} / ${formatBytes(total)}`;
  if (current) return { left: left(current.used, current.total), at: '今' };
  if (rec?.lastTraffic) return { left: left(rec.lastTraffic.used, rec.lastTraffic.total), at: when(rec.lastTraffic.at) };
  if (a.cachedTraffic && a.cachedTraffic.total > 0)
    return { left: left(a.cachedTraffic.used, a.cachedTraffic.total), at: 'Linkexの記録' };
  return { left: '未確認', at: '' };
}

function expiryText(a: LinkexAccount): { text: string; warn: boolean } {
  const left = expiresAt(a) - Date.now();
  if (left === -Infinity) return { text: '期限が読めないため使いません', warn: true };
  if (!Number.isFinite(left)) return { text: '不明', warn: false };
  if (left <= 0) return { text: '期限切れ', warn: true };
  const days = Math.floor(left / (24 * HOUR));
  const warn = left < EXPIRY_WARN_MS;
  return { text: `${days >= 1 ? `${days}日` : `${Math.floor(left / HOUR)}時間`}${warn ? '（もうすぐ切れます）' : ''}`, warn };
}

export function warningText(w: AccountWarning): string {
  switch (w.kind) {
    case 'expiring': {
      const span = w.hoursLeft >= 24 ? `${Math.floor(w.hoursLeft / 24)}日（${w.hoursLeft}時間）` : `${w.hoursLeft}時間`;
      return `${w.name} はあと${span}で Linkex の一覧から消えます。Edge を開いていれば、1時間以内に拡張機能がログイン情報を更新して延ばします`;
    }
    case 'refreshFailed':
      return `${w.name} のログイン情報を更新できず、期限を延ばせませんでした。Linkex で ${w.name} にログインし直してください`;
    case 'gone':
      return `${w.name} が Linkex の一覧から消えました。使うには、ログインし直して足してください`;
  }
}

export function setupAccountsView() {
  const table = $<HTMLTableElement>('accounts-table');
  const details = $<HTMLDetailsElement>('accounts');
  const empty = $('accounts-empty');
  const toggle = $<HTMLInputElement>('switch-accounts');
  const warnings = $('account-warnings');

  // ---------- CSVから足す ----------
  const importButton = $<HTMLButtonElement>('accounts-import');
  const importFile = $<HTMLInputElement>('accounts-import-file');
  const importResult = $('accounts-import-result');
  const showImport = (text: string) => {
    importResult.textContent = text;
  };
  importButton.addEventListener('click', () => importFile.click());

  // ---------- 転送量を確かめる ----------
  const checkAllButton = $<HTMLButtonElement>('accounts-check-traffic');
  /** 確かめて結果を出す。uid が無ければ、今使っていないアカウント全部 */
  async function checkTraffic(button: HTMLButtonElement, uid?: string) {
    // 一覧の行のボタンは絵だけなので、文字は変えない
    const label = uid ? null : button.textContent;
    button.disabled = true;
    if (label !== null) button.textContent = '確認中…';
    try {
      const res = await send({ type: 'accounts.checkTraffic', ...(uid ? { uid } : {}) });
      if (!res.ok) {
        showImport(`転送量を確かめられませんでした: ${res.error}`);
        return;
      }
      const { checked, failed } = res.data;
      const failedText = failed.map((f) => `${f.name}: ${f.reason}`).join('、');
      if (uid) {
        if (failed.length) showImport(`転送量を確かめられませんでした（${failedText}）`);
      } else {
        showImport(`${checked}件の転送量を確かめました${failed.length ? `（確かめられなかったもの: ${failedText}）` : ''}`);
      }
      await refresh();
    } finally {
      button.disabled = false;
      if (label !== null) button.textContent = label;
    }
  }
  checkAllButton.addEventListener('click', () => void checkTraffic(checkAllButton));
  importFile.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    importFile.value = ''; // 同じファイルを選び直しても読み直せるように
    if (!file) return;
    importButton.disabled = true;
    try {
      const parsed = parseAccountCsv(await file.text());
      // 同じ理由の行は件数でまとめる（作成に失敗した行がたくさんあっても読めるように）
      const byReason = new Map<string, number[]>();
      for (const s of parsed.skipped) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s.line]);
      const notes = [...byReason].map(([reason, lines]) =>
        lines.length > 3 ? `${reason} ${lines.length}行` : `${reason}（${lines.join('・')}行目）`,
      );
      if (parsed.accounts.length === 0) {
        showImport(`足せるアカウントがありませんでした${notes.length ? `（${notes.join('、')}）` : ''}`);
        return;
      }
      const res = await send({ type: 'accounts.import', accounts: parsed.accounts });
      if (!res.ok) {
        showImport(`足せませんでした: ${res.error}`);
        return;
      }
      const r = res.data;
      const parts = [`${r.added}件を足しました`];
      if (r.renewed) parts.push(`期限切れ・外されていた ${r.renewed}件を入れ直しました`);
      const exists = r.skipped.filter((s) => s.reason === 'すでにあります').length;
      if (exists) parts.push(`すでにある ${exists}件はそのままにしました`);
      for (const s of r.skipped) if (s.reason !== 'すでにあります') notes.push(`${s.uid}: ${s.reason}`);
      showImport(`${parts.join('。')}${notes.length ? `（足さなかったもの: ${notes.join('、')}）` : ''}`);
      await refresh();
    } catch (e) {
      showImport(`読めませんでした: ${errorText(e)}`);
    } finally {
      importButton.disabled = false;
    }
  });

  toggle.addEventListener('change', async () => {
    const res = await send({ type: 'settings.set', patch: { switchAccounts: toggle.checked } });
    if (!res.ok) {
      toggle.checked = !toggle.checked;
      showImport(`保存できませんでした: ${res.error}`);
    }
  });

  function renderWarnings(list: AccountWarning[]) {
    warnings.replaceChildren(
      ...list.map((w) => {
        const row = el('div', 'account-warning');
        row.append(el('span', '', warningText(w)));
        if (w.kind === 'gone') {
          const button = el('button', 'small', '知らせを消す');
          button.type = 'button';
          button.addEventListener('click', async () => {
            const res = await send({ type: 'accounts.forget', uid: w.uid });
            if (!res.ok) {
              showImport(`知らせを消せませんでした: ${res.error}`);
            }
            await refresh();
          });
          row.append(button);
        }
        return row;
      }),
    );
    warnings.hidden = list.length === 0;
  }

  function render(view: AccountsView, currentTraffic: { used: number; total: number } | null) {
    toggle.checked = view.switchAccounts;
    renderWarnings(view.warnings);
    const s = view.snapshot;
    const tbody = table.tBodies[0];
    if (!s || s.accounts.length === 0) {
      tbody.replaceChildren();
      details.hidden = true;
      empty.hidden = false;
      empty.textContent = s
        ? 'Linkex に覚えさせてあるアカウントがありません'
        : 'Linkexのアカウントを読めませんでした（Linkexにログインしているか確かめてください）';
      return;
    }
    details.hidden = false;
    empty.hidden = true;
    $('accounts-title').textContent = `アカウントの一覧（${s.accounts.length}件）`;
    const all = view.switchAccounts ? combinedTraffic(view, currentTraffic, Date.now()) : null;
    $('accounts-left').textContent = all
      ? `転送量の残り ${formatBytes(all.totalTraffic - all.usedTraffic)}（確かめた${all.accounts ?? 1}件の合計）`
      : '';
    const disabled = new Set(view.disabled);
    // 今使っているアカウントを先頭に出す（ほかは Linkex の並びのまま）
    const isCurrent = (a: LinkexAccount) => a.uid === s.currentUid;
    const ordered = [...s.accounts.filter(isCurrent), ...s.accounts.filter((a) => !isCurrent(a))];
    tbody.replaceChildren(
      ...ordered.map((a) => {
        const tr = el('tr');
        const current = isCurrent(a);
        // 名前がメールアドレスの前半と同じなら、メールアドレスだけを出す
        const name = a.email.startsWith(`${a.name}@`) ? a.email : a.name;

        const onCell = el('td');
        const label = el('label', 'check');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = !disabled.has(a.uid);
        box.setAttribute('aria-label', `${a.name} を切り替えに使う`);
        box.addEventListener('change', async () => {
          const res = await send({ type: 'accounts.setEnabled', uid: a.uid, on: box.checked });
          if (!res.ok) {
            box.checked = !box.checked;
            showImport(`${a.name} の設定を保存できませんでした: ${res.error}`);
          }
        });
        label.append(box, document.createTextNode(name));
        if (a.email && a.email !== name) label.append(el('span', 'muted', a.email));
        if (current) label.append(el('span', 'muted', '使用中'));
        onCell.append(label);

        const traffic = trafficText(a, view.records[a.uid], current ? currentTraffic : null);
        const atCell = el('td', 'checked-at muted', traffic.at);
        // 今使っているアカウントは画面が自分で /traffic を聞いているので、確かめるボタンは出さない
        if (!current) {
          const check = el('button', 'icon-button');
          check.type = 'button';
          check.title = '転送量を確かめる';
          check.setAttribute('aria-label', `${a.name} の転送量を確かめる`);
          check.append(icon('refresh-cw'));
          check.addEventListener('click', () => void checkTraffic(check, a.uid));
          atCell.append(' ', check);
        }

        const expiry = expiryText(a);
        tr.append(onCell, el('td', '', traffic.left), atCell, el('td', expiry.warn ? 'warn-text' : '', expiry.text));
        return tr;
      }),
    );
  }

  /** 一覧を読み直す。今のアカウントの転送量は、呼ぶ側が取ったものを使う。読めなければ null */
  let lastTraffic: { used: number; total: number } | null = null;
  async function refresh(currentTraffic?: { used: number; total: number } | null): Promise<AccountsView | null> {
    if (currentTraffic !== undefined) lastTraffic = currentTraffic;
    const res = await send({ type: 'accounts.list' });
    if (!res.ok) {
      empty.hidden = false;
      empty.textContent = `アカウントを読めませんでした: ${res.error}`;
      return null;
    }
    render(res.data, lastTraffic);
    return res.data;
  }

  return { refresh };
}
