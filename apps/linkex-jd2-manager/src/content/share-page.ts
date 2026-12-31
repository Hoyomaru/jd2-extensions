/**
 * Linkexの共有ページ（linkex.io・l2e.click の /f/・/d/・/s/<token>）に「キューに追加」パネルを出す。
 * ページのデザインに影響しないよう、Shadow DOM の中に描く。
 * 入り口は entrypoints/content.ts（1ファイルにまとめるのは WXT が行う）。
 */
import { ENGINE_KEY, type EngineState, type QueueItem } from '../shared/queue';
import { watchQueue } from '../shared/queue-chunks';
import { parseShareToken } from '../shared/share-url';
import { send } from '../shared/messages';
import { WALK_PROGRESS_KEY, type WalkProgress } from '../shared/walk';
import { errorText } from '../shared/error-text';
import { WATCHES_KEY } from '../shared/share-watch';
import { setupFolder } from './share-folder';
import { setupAdding } from './share-panel-adding';
import type { OtherItem, PanelContext } from './share-panel-context';
import { setupStatus } from './share-panel-status';
import { ICON_MINUS, ICON_PLUS, LOGO, STYLE } from './share-panel-style';
import { setupWatch } from './share-panel-watch';

/**
 * 共有ページにパネルを付ける。中身は役割ごとのファイルに分けてある:
 * - setupStatus: 全体の状態（実行中・停止中）と、このリンクの進み具合（share-panel-status.ts）
 * - setupFolder: 今開いているフォルダ（share-folder.ts）
 * - setupAdding: 全部キューに追加・選んで追加（share-panel-adding.ts）
 * - setupWatch: 新着を見張る（share-panel-watch.ts）
 */
function mount(token: string): { host: HTMLElement; dispose: () => void } {
  const host = document.createElement('div');
  host.id = 'linkex-jd2-panel';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>${STYLE}</style>
    <div class="panel">
      <div class="head">
        <span class="logo">${LOGO}</span>
        <span class="title">Linkex JD2 Manager</span>
        <span class="mini" hidden><span class="ring"></span><span class="mini-text"></span></span>
        <span class="pill engine-pill">停止中</span>
        <button class="icon" data-act="collapse" title="小さくする" aria-label="小さくする"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9" /></svg></button>
      </div>
      <div class="body">
        <div class="share" hidden>
          <span class="label">この共有</span>
          <span class="value share-size"></span>
        </div>
        <div class="actions">
          <button class="primary" data-act="all">全部キューに追加</button>
          <button data-act="pick">選んで追加</button>
        </div>
        <div class="watch-row">
          <button data-act="watch" title="今の中身を基準に、これから足されたファイルを見張ります（新着は自動でキューに入り、全部終わっていれば開始します）">新着を見張る</button>
          <span class="watch-on" hidden>見張り中</span>
          <button class="link" data-act="watch-open" hidden>扱いを変える</button>
        </div>
        <div class="folder" hidden>
          <div class="share folder-line">
            <span class="label">このフォルダ</span>
            <span class="value folder-name"></span>
          </div>
          <div class="actions">
            <button class="primary" data-act="folder-all">このフォルダを全部追加</button>
            <button data-act="folder-pick">このフォルダから選ぶ</button>
          </div>
        </div>
        <label class="check"><input type="checkbox" data-act="autostart" checked /> 追加したら開始する</label>
        <input type="search" class="search" placeholder="ファイル名・フォルダ名で絞り込み" aria-label="ファイルを検索" hidden />
        <div class="filters" hidden>
          <span class="kinds" role="group" aria-label="種類で絞り込み"></span>
          <select class="min-size" aria-label="大きさで絞り込み">
            <option value="0">大きさを問わない</option>
            <option value="1048576">1MB以上</option>
            <option value="10485760">10MB以上</option>
            <option value="104857600">100MB以上</option>
            <option value="1073741824">1GB以上</option>
          </select>
        </div>
        <div class="pick-head" hidden>
          <label class="check"><input type="checkbox" data-act="select-all" checked /> <span class="select-all-label">すべて選択</span></label>
          <span class="pick-count"></span>
        </div>
        <div class="list" hidden></div>
        <div class="pick-actions" hidden>
          <button class="primary" data-act="add-selected">選んだファイルを追加</button>
          <button data-act="pick-cancel">やめる</button>
        </div>
        <div class="status" aria-live="polite"></div>
        <div class="progress" hidden>
          <div class="p-top">
            <div class="p-pct"></div>
            <div class="p-side"><div class="p-count"></div><div class="p-bytes"></div></div>
          </div>
          <div class="meter"><div class="p-bar" style="width: 0"></div></div>
          <div class="tiles" hidden>
            <div class="tile"><span class="label">速度</span><span class="value t-speed">-</span></div>
            <div class="tile"><span class="label">残り</span><span class="value t-left">-</span></div>
            <div class="tile"><span class="label">残り時間</span><span class="value t-eta">-</span></div>
          </div>
          <div class="counts"></div>
        </div>
        <div class="foot">
          <button class="link" data-act="dashboard">専用ページを開く</button>
          <button data-act="toggle" hidden>開始</button>
        </div>
      </div>
    </div>`;
  document.documentElement.append(host);

  const q = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector(sel) as T;
  const panel = q<HTMLDivElement>('.panel');
  const body = q<HTMLDivElement>('.body');
  const status = q<HTMLDivElement>('.status');
  const mini = q<HTMLSpanElement>('.head .mini');

  const setStatus = (text: string, kind: '' | 'ok' | 'ng' = '') => {
    status.textContent = text;
    status.className = `status ${kind}`;
  };

  const busy = async (button: HTMLButtonElement, fn: () => Promise<void>) => {
    button.disabled = true;
    try {
      await fn();
    } catch (e) {
      setStatus(errorText(e), 'ng');
    } finally {
      button.disabled = false;
    }
  };
  const ctx: PanelContext = { token, q, setStatus, busy };

  // ---------- 小さくする（状態は覚えておく） ----------
  const collapseButton = q<HTMLButtonElement>('[data-act="collapse"]');
  const isCollapsed = () => panel.classList.contains('collapsed');
  const setCollapsed = (collapsed: boolean) => {
    panel.classList.toggle('collapsed', collapsed);
    body.hidden = collapsed;
    mini.hidden = !collapsed || !q('.mini-text').textContent;
    collapseButton.innerHTML = collapsed ? ICON_PLUS : ICON_MINUS;
    collapseButton.title = collapsed ? 'Linkex JD2 Manager を開く' : '小さくする';
    collapseButton.setAttribute('aria-label', collapseButton.title);
    // 開いているか閉じているかを、読み上げでも伝える
    collapseButton.setAttribute('aria-expanded', String(!collapsed));
  };
  collapseButton.addEventListener('click', () => {
    const collapsed = !isCollapsed();
    setCollapsed(collapsed);
    void chrome.storage.local.set({ panelCollapsed: collapsed });
  });
  void chrome.storage.local.get('panelCollapsed').then((v) => setCollapsed(v.panelCollapsed === true));

  const statusView = setupStatus(ctx, isCollapsed);
  const folder = setupFolder(ctx);
  const adding = setupAdding(ctx, folder);
  const watching = setupWatch(ctx);

  // この共有の件はそのまま、ほかの共有の件は中身を見分けるのに要る分だけを持つ
  const unwatchQueue = watchQueue<QueueItem | OtherItem>(
    (all) => {
      const mine = all.filter((i): i is QueueItem => i.shareToken === token);
      statusView.setQueue(mine);
      adding.setQueue(mine, all);
    },
    (i) => {
      if (i.shareToken === token) return i;
      return i.hash && i.state !== 'skipped' ? { shareToken: i.shareToken, hash: i.hash, state: i.state } : null;
    },
  );
  void chrome.storage.local.get([ENGINE_KEY, WATCHES_KEY]).then((v) => {
    watching.setWatches(v[WATCHES_KEY]);
    statusView.setEngine(v[ENGINE_KEY] as EngineState | undefined);
  });
  const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'local') return;
    if (changes[ENGINE_KEY]) statusView.setEngine(changes[ENGINE_KEY].newValue as EngineState | undefined);
    if (changes[WATCHES_KEY]) watching.setWatches(changes[WATCHES_KEY].newValue);
    adding.onHashChange(changes);
    if (changes[WALK_PROGRESS_KEY]) {
      adding.onWalkProgress(changes[WALK_PROGRESS_KEY].newValue as Record<string, WalkProgress> | undefined);
    }
  };
  chrome.storage.onChanged.addListener(onStorage);

  q<HTMLButtonElement>('[data-act="dashboard"]').addEventListener('click', () => {
    void send({ type: 'dashboard.open' });
  });

  return {
    host,
    dispose: () => {
      chrome.storage.onChanged.removeListener(onStorage);
      unwatchQueue();
      statusView.dispose();
      folder.dispose();
    },
  };
}

// 共有ページはページ遷移せずにURLが変わることがあるので、URLの変化を見て付け直す
let current: { token: string; host: HTMLElement; dispose: () => void } | null = null;
function sync() {
  const token = parseShareToken(location.href);
  if (current && current.token === token) return;
  current?.host.remove();
  current?.dispose();
  current = token ? { token, ...mount(token) } : null;
}

/** パネルを出し、URL の変化を見張り始める */
export function startSharePage(): void {
  sync();
  setInterval(sync, 1000);
}
