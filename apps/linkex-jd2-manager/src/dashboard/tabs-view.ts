/**
 * 専用ページの「タブ整理」タブ。開いている共有ページのタブの数と手動の整理、最近閉じたタブの一覧。
 * 閉じる・開き直すのは Service Worker（background/share-tabs.ts）に頼む
 */
import { CLOSED_REASONS, CLOSED_TABS_KEY, type ClosedTab, countShareTabs, normalizeClosedTabs } from '../shared/closed-tabs';
import { send } from '../shared/messages';
import { clockText } from '../shared/share-watch';
import { secondPress } from '../ui/confirm';
import { el, reconcile } from '../ui/dom';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function setupTabsView(onError: (e: unknown) => void) {
  let closed: ClosedTab[] = [];
  const tidyButton = $<HTMLButtonElement>('tabs-tidy');
  const clearButton = $<HTMLButtonElement>('closed-clear');
  const list = $<HTMLUListElement>('closed-list');

  // ---------- 今のタブ ----------
  async function refreshCount() {
    const { total, duplicates } = countShareTabs(await chrome.tabs.query({}));
    $('tabs-count').textContent = `開いている共有ページ ${total}・重複 ${duplicates}`;
    tidyButton.disabled = duplicates === 0;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** タブの変化は続けて届くので、まとめて数える */
  const refreshSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void refreshCount().catch(onError), 300);
  };
  chrome.tabs.onUpdated.addListener((_id, info) => {
    if (info.url || info.pinned !== undefined) refreshSoon();
  });
  chrome.tabs.onRemoved.addListener(refreshSoon);

  tidyButton.addEventListener('click', async () => {
    tidyButton.disabled = true;
    const res = await send({ type: 'tabs.tidy' });
    if (res.ok) $('tabs-result').textContent = `重複 ${res.data}件を閉じました`;
    else onError(res.error);
    refreshSoon();
  });

  // ---------- 最近閉じたタブ ----------
  function renderRow(e: ClosedTab, now: number): HTMLLIElement {
    const li = el('li', 'watch');
    const head = el('div', 'watch-head');
    const name = el('span', 'watch-name', e.title || e.token);
    name.title = e.url;
    const button = el('button', 'small', '開き直す');
    button.type = 'button';
    button.setAttribute('aria-label', `「${e.title || e.token}」を開き直す`);
    button.addEventListener('click', async () => {
      button.disabled = true;
      const res = await send({ type: 'tabs.reopen', url: e.url, at: e.at });
      if (res.ok) return;
      onError(res.error);
      button.disabled = false;
    });
    head.append(name, button);
    li.append(head, el('div', 'watch-meta', `${CLOSED_REASONS[e.reason]}・${clockText(e.at, now)}・${e.token}`));
    return li;
  }

  function render() {
    const now = Date.now();
    closed = normalizeClosedTabs(closed, now);
    $('closed-empty').hidden = closed.length > 0;
    clearButton.hidden = closed.length === 0;
    $('closed-title').textContent = closed.length ? `最近閉じたタブ（${closed.length}）` : '最近閉じたタブ';
    reconcile(
      list,
      closed.map((e) => ({ key: `${e.at}:${e.url}`, sig: clockText(e.at, now), render: () => renderRow(e, now) })),
    );
  }
  clearButton.addEventListener('click', async () => {
    if (!secondPress(clearButton, 'もう一度押すと消します')) return;
    const res = await send({ type: 'tabs.clearClosed' });
    if (!res.ok) onError(res.error);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[CLOSED_TABS_KEY]) return;
    closed = normalizeClosedTabs(changes[CLOSED_TABS_KEY].newValue, Date.now());
    render();
  });
  void chrome.storage.local.get(CLOSED_TABS_KEY).then((stored) => {
    closed = normalizeClosedTabs(stored[CLOSED_TABS_KEY], Date.now());
    render();
  });
  refreshSoon();
}
