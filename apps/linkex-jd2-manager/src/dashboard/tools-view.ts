/** 専用ページの「設定」タブの、自己診断と、設定・見張りの書き出し・読み込み */
import { exportConfig, parseConfig } from '../shared/config-io';
import { type DiagLine, type DiagState, diagText } from '../shared/diagnose';
import { send } from '../shared/messages';
import { fileStamp } from '../shared/records-io';
import { normalizeWatches, WATCHES_KEY } from '../shared/share-watch';
import { el } from '../ui/dom';
import { downloadText } from '../ui/download';
import { icon } from '../ui/icon';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const DIAG_ICONS = { ok: 'check', warn: 'triangle-alert', ng: 'x', info: 'info' } as const satisfies Record<DiagState, string>;
/** 印の意味を、読み上げでも伝える */
const DIAG_NAMES: Record<DiagState, string> = { ok: '問題なし', warn: '注意', ng: '要対応', info: '' };

/** 報告に添える、拡張機能とブラウザの版 */
function aboutText(): string {
  const browser = /Edg\/([\d.]+)/.exec(navigator.userAgent) ?? /Chrome\/([\d.]+)/.exec(navigator.userAgent);
  const name = navigator.userAgent.includes('Edg/') ? 'Edge' : 'Chrome';
  return `Linkex JD2 Manager ${chrome.runtime.getManifest().version}（${name} ${browser?.[1] ?? '?'}）`;
}

export function setupToolsView(opts: {
  action: (button: HTMLButtonElement, fn: () => Promise<void>) => void;
  onError: (e: unknown) => void;
  /** 設定が置きかわった（欄を読み直す） */
  onSettingsReplaced: () => Promise<void>;
}): void {
  // ---------- 自己診断 ----------
  const status = $('diagnose-status');
  const copy = $<HTMLButtonElement>('diagnose-copy');
  let lines: DiagLine[] = [];
  opts.action($<HTMLButtonElement>('diagnose'), async () => {
    copy.hidden = true;
    $('diagnose-lines').replaceChildren();
    status.textContent = '診断中…（最長で1分ほど）';
    const res = await send({ type: 'diagnose' });
    if (!res.ok) {
      status.textContent = '';
      throw new Error(res.error);
    }
    lines = res.data;
    const problems = lines.filter((l) => l.state === 'ng').length;
    status.textContent = problems ? `直したほうがよい所が ${problems}つあります` : '大きな問題は見つかりませんでした';
    $('diagnose-lines').replaceChildren(
      ...lines.map((l) => {
        const li = el('li');
        const mark = icon(DIAG_ICONS[l.state], l.state, DIAG_NAMES[l.state]);
        li.append(mark, el('span', 'diag-label', l.label), el('span', '', l.text));
        return li;
      }),
    );
    copy.hidden = false;
  });
  opts.action(copy, async () => {
    await navigator.clipboard.writeText(diagText(lines, aboutText()));
    status.textContent = 'コピーしました';
  });

  // ---------- 設定と見張りの書き出し・読み込み ----------
  const result = $('config-result');
  opts.action($<HTMLButtonElement>('config-export'), async () => {
    const [settings, stored] = await Promise.all([send({ type: 'settings.get' }), chrome.storage.local.get(WATCHES_KEY)]);
    if (!settings.ok) throw new Error(settings.error);
    const now = Date.now();
    const watches = normalizeWatches(stored[WATCHES_KEY]);
    downloadText(
      `linkex-jd2-manager-settings-${fileStamp(now)}.json`,
      exportConfig(settings.data, watches, now),
      'application/json',
    );
    result.textContent = `設定と見張り ${watches.length}件を書き出しました`;
  });
  const input = $<HTMLInputElement>('config-import-file');
  $('config-import').addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    result.textContent = '';
    try {
      // 書き出すときに付けた BOM を外す
      const parsed = parseConfig((await file.text()).replace(/^\uFEFF/, ''));
      if (!parsed.ok) throw new Error(parsed.error);
      const res = await send({ type: 'config.import', settings: parsed.settings, watches: parsed.watches });
      if (!res.ok) throw new Error(res.error);
      await opts.onSettingsReplaced();
      const already = parsed.watches.length - res.data.watches;
      const parts = [`設定を置きかえ、見張りを ${res.data.watches}件足しました`];
      if (already) parts.push(`もう見張っていた共有 ${already}件はそのままです`);
      if (parsed.skipped.length) parts.push(`読み飛ばしたもの：${parsed.skipped.join('、')}`);
      result.textContent = parts.join('。');
    } catch (e) {
      opts.onError(e);
    }
  });
}
