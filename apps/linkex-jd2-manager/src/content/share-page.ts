/**
 * Linkexの共有ページ（/f/<token>, l2e.click/d/<token>）に「キューに追加」パネルを出す。
 * ページのデザインに影響しないよう、Shadow DOM の中に描く。
 * 入り口は entrypoints/content.ts（1ファイルにまとめるのは WXT が行う）。
 */
import { formatBytes } from '../shared/format';
import { ENGINE_KEY, GROUP_OF, HASHES_KEY, STATE_LABELS, type EngineState, type QueueItem } from '../shared/queue';
import { watchQueue } from '../shared/queue-chunks';
import { parseShareToken } from '../shared/share-url';
import { laterCopies, matchesQuery } from '../shared/files';
import { fileKind, KIND_LABELS, type FileKind } from '../shared/media-type';
import { engineView } from '../ui/live';
import { bytesText, countChips, countText, etaText, leftText, overviewOf, percentHtml, setBar, speedText } from '../ui/summary';
import { send } from '../shared/messages';
import { truncatedText, WALK_PROGRESS_KEY, walkKey, type WalkedFile, type WalkProgress } from '../shared/walk';
import { errorText } from '../shared/error-text';
import { el } from '../ui/dom';
import { normalizeWatches, WATCHES_KEY } from '../shared/share-watch';
import { setupFolder, type FolderView } from './share-folder';
import type { PanelContext } from './share-panel-context';
import { ICON_MINUS, ICON_PLUS, LOGO, STYLE } from './share-panel-style';

/**
 * 共有ページにパネルを付ける。中身は役割ごとに分けてある:
 * - setupStatus: 全体の状態（実行中・停止中）と、このリンクの進み具合
 * - setupFolder: 今開いているフォルダ（share-folder.ts）
 * - setupAdding: 全部キューに追加・選んで追加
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

  const unwatchQueue = watchQueue((all) => {
    statusView.setQueue(all);
    adding.setQueue(all);
  });
  void chrome.storage.local.get([ENGINE_KEY, WATCHES_KEY]).then((v) => {
    watching.setWatches(v[WATCHES_KEY]);
    statusView.setEngine(v[ENGINE_KEY] as EngineState | undefined);
  });
  const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'local') return;
    if (changes[ENGINE_KEY]) statusView.setEngine(changes[ENGINE_KEY].newValue as EngineState | undefined);
    if (changes[WATCHES_KEY]) watching.setWatches(changes[WATCHES_KEY].newValue);
    if (changes[HASHES_KEY]) adding.setHashes((changes[HASHES_KEY].newValue as Record<string, unknown> | undefined) ?? {});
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

/** 新着を見張る（見張っていれば「見張り中」と、専用ページの見張りタブへの入口を出す） */
function setupWatch({ token, q, setStatus, busy }: PanelContext): { setWatches: (stored: unknown) => void } {
  const button = q<HTMLButtonElement>('[data-act="watch"]');
  const on = q<HTMLSpanElement>('.watch-on');
  const open = q<HTMLButtonElement>('[data-act="watch-open"]');
  button.addEventListener('click', () =>
    busy(button, async () => {
      button.textContent = '読み込み中…';
      setStatus('共有の今の中身を読み込んでいます（基準にします）…');
      try {
        const res = await send({ type: 'watch.add', text: token });
        if (!res.ok) throw new Error(res.error);
        const r = res.data;
        if (r.failed.length) throw new Error(r.failed[0].error);
        if (r.added.length) {
          setStatus(`見張りに足しました（今ある ${r.added[0].files}件を基準に、これから足されたファイルを扱います）`, 'ok');
        } else {
          setStatus('もう見張っています', 'ok');
        }
      } finally {
        button.textContent = '新着を見張る';
      }
    }),
  );
  open.addEventListener('click', () => {
    void send({ type: 'dashboard.open', tab: 'watch' });
  });
  return {
    setWatches: (stored) => {
      const watched = normalizeWatches(stored).some((w) => w.token === token);
      button.hidden = watched;
      on.hidden = !watched;
      open.hidden = !watched;
    },
  };
}

/** 全体の状態（実行中・停止中）と、このリンクの進み具合 */
function setupStatus(
  { token, q, busy }: PanelContext,
  isCollapsed: () => boolean,
): { setEngine: (engine: EngineState | undefined) => void; setQueue: (all: QueueItem[]) => void; dispose: () => void } {
  const mini = q<HTMLSpanElement>('.head .mini');
  // ---------- 全体の状態（実行中・停止中） ----------
  let engine: EngineState | undefined;
  const toggleButton = q<HTMLButtonElement>('[data-act="toggle"]');
  const renderEngine = () => {
    const view = engineView(engine, mine);
    const pill = q('.engine-pill');
    pill.textContent = view.pill;
    pill.className = `pill engine-pill ${view.tone}`;
    pill.title = view.message;
    toggleButton.textContent = view.paused ? '開始' : '一時停止';
    toggleButton.dataset.icon = view.paused ? 'play' : 'pause';
    toggleButton.className = view.paused ? 'primary' : '';
  };
  toggleButton.addEventListener('click', () =>
    busy(toggleButton, async () => {
      const res = await send({ type: engine?.paused === false ? 'queue.pause' : 'queue.start' });
      if (!res.ok) throw new Error(res.error);
    }),
  );

  // ---------- このリンクの進み具合 ----------
  let mine: QueueItem[] = [];
  /** JD2から取った今の進み具合（jdId → 取得済みバイト・速度） */
  let live = new Map<string, { completed: number; speed: number }>();

  const renderProgress = () => {
    const box = q<HTMLDivElement>('.progress');
    box.hidden = mine.length === 0;
    toggleButton.hidden = mine.length === 0;
    if (mine.length === 0) {
      q('.mini-text').textContent = '';
      mini.hidden = true;
      return;
    }
    const s = overviewOf(mine, live);
    q('.p-pct').innerHTML = percentHtml(s);
    q('.p-count').textContent = countText(s);
    q('.p-bytes').textContent = bytesText(s);
    setBar(q('.p-bar'), s.pct, 'この共有の進み具合');

    const busyNow = s.counts.active + s.counts.waiting > 0;
    q('.tiles').hidden = !busyNow;
    q('.t-speed').textContent = speedText(s);
    q('.t-left').textContent = leftText(s);
    q('.t-eta').textContent = etaText(s);
    q('.counts').replaceChildren(...countChips(s.counts));

    q('.mini-text').textContent = `${Math.floor(s.pct)}%・${s.counts.done}/${s.target}`;
    q<HTMLSpanElement>('.ring').style.setProperty('--p', `${s.pct}%`);
    mini.hidden = !isCollapsed();
  };

  const setQueue = (all: QueueItem[]) => {
    mine = all.filter((i) => i.shareToken === token);
    renderProgress();
    // 一時停止中の文（JD2 に渡した件数）は、このリンクの件から数える
    renderEngine();
  };

  // ダウンロード中のファイルがあり、ページが見えているときだけ、JD2に速度を聞きに行く
  const speedTimer = setInterval(async () => {
    if (document.visibilityState !== 'visible' || !mine.some((i) => i.state === 'downloading')) {
      if (live.size) {
        live = new Map();
        renderProgress();
      }
      return;
    }
    const res = await send({ type: 'jd.active' });
    live = new Map(res.ok ? res.data.active.map((a) => [a.jdId, { completed: a.completedLength, speed: a.downloadSpeed }]) : []);
    renderProgress();
  }, 1500);

  return {
    setEngine: (next) => {
      engine = next;
      renderEngine();
    },
    setQueue,
    dispose: () => clearInterval(speedTimer),
  };
}

/** 全部キューに追加・選んで追加 */
function setupAdding(
  { token, q, setStatus, busy }: PanelContext,
  folder: FolderView,
): {
  setQueue: (all: QueueItem[]) => void;
  /** ダウンロード済みの記録（中身のハッシュ → 名前・時刻）が変わった */
  setHashes: (hashes: Record<string, unknown>) => void;
  /** 共有を読んでいる途中の件数（読み込みごと。いま読んでいるものだけ表示する） */
  onWalkProgress: (all: Record<string, WalkProgress> | undefined) => void;
} {
  const list = q<HTMLDivElement>('.list');
  const pickActions = q<HTMLDivElement>('.pick-actions');
  const pickHead = q<HTMLDivElement>('.pick-head');
  const autostart = q<HTMLInputElement>('[data-act="autostart"]');
  const selectAll = q<HTMLInputElement>('[data-act="select-all"]');
  const search = q<HTMLInputElement>('.search');
  /** 一覧に出している読み取り結果。collapseRoot は追加するときにそのまま渡す（全体から選んでもフォルダから選んでも保存先がそろう） */
  let walked: { shareName: string; files: WalkedFile[]; collapseRoot: boolean } | null = null;
  /** このリンクのファイルで、キューに入っているもの（共有側のID → 件） */
  let queued = new Map<string, QueueItem>();
  /** ほかの共有の件のうち、キューに入っている中身のハッシュ（→ その件） */
  let queuedHashes = new Map<string, QueueItem>();
  /** 一覧のファイルのうち、同じ中身が一覧の前のほうにあるもの（追加しても入らないので選べなくする） */
  let copies = new Set<string>();
  /** ダウンロード済みの記録にある中身のハッシュ。「選んで追加」を開いたときに読む */
  let downloaded: Set<string> | null = null;
  const filters = q<HTMLDivElement>('.filters');
  const minSize = q<HTMLSelectElement>('.min-size');
  /** 「選んで追加」の種類の絞り込み（null ならすべて） */
  let kind: FileKind | null = null;

  /** warning: 大きすぎて一部を読み切れなかったときの知らせ（読めた分は追加している） */
  const afterAdd = async (
    r: { added: number; addedBytes: number; alreadyQueued: number; sameContent: number },
    warning?: string | null,
  ) => {
    const { added, addedBytes, alreadyQueued: already, sameContent } = r;
    const notes: string[] = [];
    if (already) notes.push(`すでにあった ${already}件`);
    if (sameContent) notes.push(`同じ中身のため省いた ${sameContent}件`);
    let text = `${added}件（${formatBytes(addedBytes)}）をキューに追加しました${notes.length ? `（${notes.join('・')}）` : ''}`;
    if (added === 0 && already > 0 && !sameContent) text = `すべてキューに入っています（${already}件）`;
    let ok = true;
    if (autostart.checked && added > 0) {
      const res = await send({ type: 'queue.start' });
      text += res.ok ? '。処理を開始しました' : `。開始できませんでした: ${res.error}`;
      ok = res.ok;
    }
    if (warning) {
      text += `。${warning}`;
      ok = false;
    }
    // 追加はできても、開始できなかった・読み切れなかったら気づけるよう赤で出す
    setStatus(text, ok ? 'ok' : 'ng');
  };

  // ---------- この共有の大きさ ----------
  const showShareSize = (files: WalkedFile[]) => {
    const bytes = files.reduce((sum, f) => sum + (f.size ?? 0), 0);
    const unknown = files.filter((f) => f.size == null).length;
    q('.share-size').textContent =
      `${files.length.toLocaleString()}件・${formatBytes(bytes)}${unknown ? `（不明 ${unknown}件）` : ''}`;
    q('.share').hidden = false;
  };

  // ---------- 共有の中身を読む ----------
  /** 読み込み中か（途中経過を表示するため）。読んでいるもの（共有・フォルダ）の呼び名 */
  let loading = false;
  let loadingWhat = '共有';
  /** 読んでいるもの（共有全体かフォルダか）の印。途中経過はこれで選ぶ（先読みのほかの読み込みと混ぜない） */
  let loadingKey = walkKey(token);
  /** 押す前（マウスを乗せたとき）に読み始めておく。結果は Service Worker が覚えていて、押したときに使われる */
  let prefetched = false;
  const prefetch = () => {
    if (prefetched) return;
    prefetched = true;
    void send({ type: 'share.walk', token }).then((res) => {
      if (res.ok) showShareSize(res.data.files);
      else prefetched = false;
    });
  };
  const withLoading = async <T>(fn: () => Promise<T>, what = '共有', path: string[] = []): Promise<T> => {
    loading = true;
    loadingWhat = what;
    loadingKey = walkKey(token, path);
    setStatus(`${what}の中身を読み込み中…`);
    try {
      return await fn();
    } finally {
      loading = false;
    }
  };

  // ---------- 選んで追加 ----------
  /**
   * 一覧の行。作ったときに覚えておき、毎回ページから探し直さない
   * （何万件もある共有で、絞り込みやキューの更新のたびに全部を探すと重い）
   */
  type Row = { file: WalkedFile; row: HTMLLabelElement; box: HTMLInputElement; tag: HTMLDivElement; tagKey: string };
  let rows: Row[] = [];
  /** 選べて、いま表示されているもの（絞り込んでいるときは、追加も件数もこれだけが対象） */
  const shownRows = () => rows.filter((r) => !r.box.disabled && !r.row.hidden);

  const updatePickCount = () => {
    if (!walked) return;
    const visible = shownRows();
    const checked = visible.filter((r) => r.box.checked);
    const bytes = checked.reduce((sum, r) => sum + (r.file.size ?? 0), 0);
    q('.pick-count').textContent = `${checked.length} / ${visible.length}件・${formatBytes(bytes)}`;
    selectAll.checked = visible.length > 0 && checked.length === visible.length;
    selectAll.disabled = visible.length === 0;
    q<HTMLButtonElement>('[data-act="add-selected"]').disabled = checked.length === 0;
  };

  /**
   * キューに入っているファイルと、同じ中身をもう落としてあるファイルに印を付けて、選べないようにする
   * （落とし済みの中身は、追加しても「重複のため省略」になるため）。印を付けた件数を返す
   */
  const markQueued = (): { queued: number; downloaded: number; copies: number } => {
    const marked = { queued: 0, downloaded: 0, copies: 0 };
    for (const r of rows) {
      const { file, row, box, tag } = r;
      const item = queued.get(file.id);
      const sameHash = !item && file.hash ? queuedHashes.get(file.hash) : undefined;
      const done = !item && !sameHash && file.hash !== null && downloaded?.has(file.hash) === true;
      const copy = !item && !sameHash && !done && copies.has(file.id);
      const blocked = Boolean(item || sameHash || done || copy);
      let text = '';
      let ng = false;
      if (item) {
        text = `キューにあり（${STATE_LABELS[item.state]}）`;
        ng = GROUP_OF[item.state] === 'error';
        marked.queued++;
      } else if (sameHash) {
        const where = sameHash.shareToken === token ? 'この共有の別の場所' : '別の共有';
        text = `同じ中身が${where}でキューにあり（${STATE_LABELS[sameHash.state]}）`;
        marked.queued++;
      } else if (done) {
        text = '同じ中身をダウンロード済み';
        marked.downloaded++;
      } else if (copy) {
        text = '同じ中身がこの一覧の前のほうにあり';
        marked.copies++;
      }
      // 変わった行だけ書き換える（キューは処理中に何度も変わり、そのたびに全行を書き直すと重い）
      const key = `${blocked ? 1 : 0}${done || item?.state === 'done' ? 1 : 0}${ng ? 1 : 0}${text}`;
      if (key === r.tagKey) continue;
      r.tagKey = key;
      row.classList.toggle('queued', blocked);
      row.classList.toggle('done', done || item?.state === 'done');
      box.disabled = blocked;
      if (blocked) box.checked = false;
      tag.textContent = text;
      tag.className = `tag${ng ? ' ng' : ''}`;
    }
    updatePickCount();
    return marked;
  };

  /** 検索欄の語・種類・大きさで一覧を絞り込む（選んだ状態はそのまま残す） */
  const applySearch = () => {
    if (!walked) return;
    const query = search.value;
    const min = Number(minSize.value) || 0;
    let shown = 0;
    for (const { row, file } of rows) {
      // 大きさで絞っているときは、大きさが分からないファイルは出さない
      const sizeOk = min === 0 || (file.size !== null && file.size >= min);
      const hidden = !(matchesQuery(file, query) && (kind === null || fileKind(file.name) === kind) && sizeOk);
      if (row.hidden !== hidden) row.hidden = hidden;
      if (!hidden) shown++;
    }
    const filtering = query.trim() !== '' || kind !== null || min > 0;
    q('.select-all-label').textContent = filtering ? '表示中をすべて選択' : 'すべて選択';
    let empty = list.querySelector<HTMLDivElement>('.list-empty');
    if (shown === 0) {
      if (!empty) {
        empty = el('div', 'list-empty', '一致するファイルはありません');
        list.append(empty);
      }
    } else empty?.remove();
    updatePickCount();
  };
  search.addEventListener('input', applySearch);
  minSize.addEventListener('change', applySearch);

  /** 種類の絞り込みの札を作る（この共有にある種類だけ。1種類しかなければ出さない） */
  const renderKinds = () => {
    const counts = new Map<FileKind, number>();
    for (const f of walked!.files) {
      const k = fileKind(f.name);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const kinds = (Object.keys(KIND_LABELS) as FileKind[]).filter((k) => counts.has(k));
    const chips: (FileKind | null)[] = kinds.length > 1 ? [null, ...kinds] : [];
    q('.kinds').replaceChildren(
      ...chips.map((k) => {
        const chip = el('button', `chip${kind === k ? ' active' : ''}`, k === null ? 'すべて' : KIND_LABELS[k]);
        chip.type = 'button';
        chip.setAttribute('aria-pressed', String(kind === k));
        chip.append(el('span', 'n', String(k === null ? walked!.files.length : counts.get(k))));
        chip.addEventListener('click', () => {
          kind = k;
          renderKinds();
          applySearch();
        });
        return chip;
      }),
    );
  };
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) {
      e.preventDefault();
      e.stopPropagation();
      search.value = '';
      applySearch();
    }
  });

  const closePick = () => {
    list.hidden = true;
    pickActions.hidden = true;
    pickHead.hidden = true;
    search.hidden = true;
    filters.hidden = true;
  };

  const allButton = q<HTMLButtonElement>('[data-act="all"]');
  allButton.addEventListener('click', () =>
    busy(allButton, async () => {
      closePick();
      const res = await withLoading(() =>
        send({
          type: 'queue.add',
          text: token,
        }),
      );
      if (!res.ok) throw new Error(res.error);
      if (res.data.failed.length) throw new Error(`読み込めませんでした: ${res.data.failed[0].error}`);
      await afterAdd(res.data, res.data.incomplete[0]?.text);
    }),
  );

  const pickButton = q<HTMLButtonElement>('[data-act="pick"]');
  for (const b of [allButton, pickButton]) {
    b.addEventListener('pointerenter', prefetch);
    b.addEventListener('focus', prefetch);
  }
  /** 「選んで追加」の一覧を開く。path があれば、そのフォルダから下だけを出す */
  const openPick = async (path?: string[]) => {
    const [res, stored] = await Promise.all([
      withLoading(() => send({ type: 'share.walk', token, ...(path ? { path } : {}) }), path ? 'フォルダ' : '共有', path),
      chrome.storage.local.get(HASHES_KEY),
    ]);
    if (!res.ok) throw new Error(res.error);
    {
      walked = res.data;
      copies = laterCopies(walked.files);
      downloaded = new Set(Object.keys((stored[HASHES_KEY] as Record<string, unknown> | undefined) ?? {}));
      // 「この共有」の欄は共有全体の大きさなので、フォルダから読んだときは書き換えない
      if (path) folder.showSize(walked.files, path);
      else showShareSize(walked.files);
      // 何万件もあると、引数に広げて渡すだけで「Maximum call stack size exceeded」になるので、まとめてから入れる
      const fragment = document.createDocumentFragment();
      rows = walked.files.map((f) => {
        const row = el('label', 'item');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = true;
        const name = el('div', 'name', f.name);
        if (f.folders.length) name.append(el('div', 'sub', f.folders.join(' / ')));
        const tag = el('div', 'tag');
        name.append(tag);
        row.append(box, name, el('span', 'size', formatBytes(f.size)));
        fragment.append(row);
        return { file: f, row, box, tag, tagKey: '' };
      });
      list.replaceChildren(fragment);
      list.hidden = false;
      pickActions.hidden = false;
      pickHead.hidden = false;
      search.hidden = false;
      search.value = '';
      filters.hidden = false;
      kind = null;
      minSize.value = '0';
      renderKinds();
      applySearch();
      const marked = markQueued();
      // 全体の件数とサイズは「この共有」の欄に出している
      const notes: string[] = [];
      if (marked.queued) notes.push(`${marked.queued}件はキューにあり`);
      if (marked.downloaded) notes.push(`${marked.downloaded}件はダウンロード済み`);
      if (marked.copies) notes.push(`${marked.copies}件は同じ中身が一覧の前のほうにあり`);
      // 大きすぎて読み切れなかったら、一覧に全部は出ていないことを知らせる
      const warning = truncatedText(res.data.truncated);
      if (warning) notes.push(warning);
      setStatus(notes.length ? `うち ${notes.join('・')}` : '');
    }
  };
  pickButton.addEventListener('click', () => busy(pickButton, () => openPick()));

  // チェックの変化は一覧でまとめて受ける（何万行それぞれに受け手を付けない）
  list.addEventListener('change', updatePickCount);
  selectAll.addEventListener('change', () => {
    for (const r of shownRows()) r.box.checked = selectAll.checked;
    updatePickCount();
  });

  q<HTMLButtonElement>('[data-act="pick-cancel"]').addEventListener('click', () => {
    closePick();
    setStatus('');
  });

  const addSelected = q<HTMLButtonElement>('[data-act="add-selected"]');
  addSelected.addEventListener('click', () =>
    busy(addSelected, async () => {
      if (!walked) return;
      const files = shownRows()
        .filter((r) => r.box.checked)
        .map((r) => r.file);
      if (files.length === 0) throw new Error('ファイルが選ばれていません');
      const res = await send({
        type: 'queue.addFiles',
        token,
        shareName: walked.shareName,
        files,
        // 選んだ分ではなく共有全体で決めた値を使う（選び方で保存先が変わらないように）
        collapseRoot: walked.collapseRoot,
      });
      if (!res.ok) throw new Error(res.error);
      // 一覧は閉じずに残し、続けて選べるようにする（追加した行は、キューの更新で「キューにあり」になり選べなくなる）
      await afterAdd(res.data);
    }),
  );

  // ---------- 今開いているフォルダから追加 ----------
  const folderAll = q<HTMLButtonElement>('[data-act="folder-all"]');
  const folderPick = q<HTMLButtonElement>('[data-act="folder-pick"]');
  const prefetchFolder = () => {
    const path = folder.path();
    if (path) void send({ type: 'share.walk', token, path });
  };
  for (const b of [folderAll, folderPick]) {
    b.addEventListener('pointerenter', prefetchFolder);
    b.addEventListener('focus', prefetchFolder);
  }
  folderAll.addEventListener('click', () =>
    busy(folderAll, async () => {
      const path = folder.path();
      if (!path) return;
      closePick();
      const res = await withLoading(() => send({ type: 'share.walk', token, path }), 'フォルダ', path);
      if (!res.ok) throw new Error(res.error);
      folder.showSize(res.data.files, path);
      const added = await send({
        type: 'queue.addFiles',
        token,
        shareName: res.data.shareName,
        files: res.data.files,
        collapseRoot: res.data.collapseRoot,
      });
      if (!added.ok) throw new Error(added.error);
      await afterAdd(added.data);
    }),
  );
  folderPick.addEventListener('click', () =>
    busy(folderPick, async () => {
      const path = folder.path();
      if (path) await openPick(path);
    }),
  );

  return {
    setQueue: (all) => {
      queued = new Map(all.filter((i) => i.shareToken === token).map((i) => [i.sourceFileId, i]));
      // 省略した件は、ほかの件と同じ中身だったもの。印の元にはしない
      queuedHashes = new Map(
        // この共有の件も入れる（名前やフォルダが違っても同じ中身なら、追加しても入らない）。ファイルそのものの件は先に見分ける
        all.filter((i) => i.hash && i.state !== 'skipped').map((i) => [i.hash!, i]),
      );
      if (walked && !list.hidden) markQueued();
    },
    setHashes: (hashes) => {
      if (downloaded === null) return;
      downloaded = new Set(Object.keys(hashes));
      if (walked && !list.hidden) markQueued();
    },
    onWalkProgress: (all) => {
      if (!loading) return;
      const p = all?.[loadingKey];
      if (p?.phase === 'tab') setStatus('Linkexのタブを準備中…');
      else if (p) {
        const counts = `${p.files.toLocaleString()}件・${formatBytes(p.bytes)}（フォルダ ${p.folders}）`;
        setStatus(
          p.waitSec
            ? `${loadingWhat}の中身を読み込み中… ${counts}。Linkexの回数の上限（1分600回）に合わせて待っています（あと約${p.waitSec}秒）`
            : `${loadingWhat}の中身を読み込み中… ${counts}`,
        );
      }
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
