import { laterCopies, matchesQuery } from '../shared/files';
import { formatBytes } from '../shared/format';
import { fileKind, KIND_LABELS, type FileKind } from '../shared/media-type';
import { send } from '../shared/messages';
import { allHashes, hashChange, readStoredHashes } from '../shared/hash-store';
import { GROUP_OF, STATE_LABELS, type QueueItem } from '../shared/queue';
import { truncatedText, walkKey, type WalkedFile, type WalkProgress } from '../shared/walk';
import { el } from '../ui/dom';
import type { FolderView } from './share-folder';
import type { OtherItem, PanelContext } from './share-panel-context';

/** 全部キューに追加・選んで追加 */
export function setupAdding(
  { token, q, setStatus, busy }: PanelContext,
  folder: FolderView,
): {
  /** mine: この共有の件。all: ほかの共有の件も合わせたもの */
  setQueue: (mine: QueueItem[], all: OtherItem[]) => void;
  /** ダウンロード済みの記録（中身のハッシュ → 名前・時刻）が変わった */
  onHashChange: (changes: Record<string, chrome.storage.StorageChange>) => void;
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
  let queuedHashes = new Map<string, OtherItem>();
  /** 一覧のファイルのうち、同じ中身が一覧の前のほうにあるもの（追加しても入らないので選べなくする） */
  let copies = new Set<string>();
  /** ダウンロード済みの記録にある中身のハッシュ。「選んで追加」を開いたときに読む */
  let downloaded: Set<string> | null = null;
  const filters = q<HTMLDivElement>('.filters');
  const minSize = q<HTMLSelectElement>('.min-size');
  /** 「選んで追加」の種類の絞り込み（null ならすべて） */
  let kind: FileKind | null = null;

  /**
   * warning: 大きすぎて一部を読み切れなかったときの知らせ（読めた分は追加している）。
   * whole: 共有全体を追加した。全部うまくいったら、設定がオンならこのタブを閉じてもらう
   */
  const afterAdd = async (
    r: { added: number; addedBytes: number; alreadyQueued: number; sameContent: number },
    warning?: string | null,
    { whole = false } = {},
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
    if (whole && ok && added > 0) {
      const res = await send({ type: 'tabs.closeAdded', token });
      if (res.ok && res.data) text += '。このタブを閉じます';
    }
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
      await afterAdd(res.data, res.data.incomplete[0]?.text, { whole: true });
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
      readStoredHashes(),
    ]);
    if (!res.ok) throw new Error(res.error);
    {
      walked = res.data;
      copies = laterCopies(walked.files);
      downloaded = new Set(Object.keys(allHashes(stored)));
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
    setQueue: (mine, all) => {
      queued = new Map(mine.map((i) => [i.sourceFileId, i]));
      // 省略した件は、ほかの件と同じ中身だったもの。印の元にはしない
      queuedHashes = new Map(
        // この共有の件も入れる（名前やフォルダが違っても同じ中身なら、追加しても入らない）。ファイルそのものの件は先に見分ける
        all.filter((i) => i.hash && i.state !== 'skipped').map((i) => [i.hash!, i]),
      );
      if (walked && !list.hidden) markQueued();
    },
    onHashChange: (changes) => {
      // 「選んで追加」の一覧を開くまでは使わない（開くときに読む）
      if (downloaded === null) return;
      const change = hashChange(changes);
      if (change === null) return;
      const mark = () => {
        if (walked && !list.hidden) markQueued();
      };
      if (change === 'reload') {
        void readStoredHashes()
          .then((stored) => {
            downloaded = new Set(Object.keys(allHashes(stored)));
            mark();
          })
          .catch((e) => console.warn('ダウンロード済みの記録を読めませんでした', e));
        return;
      }
      for (const hash of change) downloaded.add(hash);
      mark();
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
