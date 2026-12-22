/** 共有ページで今開いているフォルダを読み、パネルの「このフォルダ」の欄に出す */
import { formatBytes } from '../shared/format';
import { crumbPath } from '../shared/share-crumbs';
import type { WalkedFile } from '../shared/walk';
import type { PanelContext } from './share-panel-context';

export interface FolderView {
  /** 今開いているフォルダ（共有のいちばん上からの名前の並び）。いちばん上・分からないときは null */
  path: () => string[] | null;
  /** 読んだフォルダの大きさを出す */
  showSize: (files: WalkedFile[], path: string[]) => void;
  dispose: () => void;
}

export function setupFolder({ q }: Pick<PanelContext, 'q'>): FolderView {
  let folderPath: string[] | null = null;
  const folderBox = q<HTMLDivElement>('.folder');
  const folderName = q<HTMLSpanElement>('.folder-name');
  /** 読んだフォルダの大きさ（フォルダごとに覚え、そのフォルダに戻ったときにも出す） */
  const folderSizes = new Map<string, string>();
  const folderKey = (path: string[]) => path.join('\u0000');
  const renderFolderName = () => {
    if (!folderPath) return;
    const name = folderPath[folderPath.length - 1];
    const size = folderSizes.get(folderKey(folderPath));
    folderName.textContent = size ? `${name}（${size}）` : name;
    folderName.title = folderPath.join(' / ');
  };
  /** 読み込んでいるあいだに別のフォルダへ移っていることがあるので、読んだフォルダの並びを受け取る */
  const showFolderSize = (files: WalkedFile[], path: string[]) => {
    const bytes = files.reduce((sum, f) => sum + (f.size ?? 0), 0);
    folderSizes.set(folderKey(path), `${files.length.toLocaleString()}件・${formatBytes(bytes)}`);
    renderFolderName();
  };
  const updateFolder = () => {
    const path = readCrumbs();
    const next = path && path.length > 0 ? path : null;
    if (folderKey(next ?? []) === folderKey(folderPath ?? [])) return;
    folderPath = next;
    folderBox.hidden = folderPath === null;
    renderFolderName();
  };
  // パンくずが変わったら（フォルダを開いた・上に戻った）読み直す。ページは細かく書き換わるので、まとめてから読む
  let folderTimer: ReturnType<typeof setTimeout> | undefined;
  const folderObserver = new MutationObserver(() => {
    clearTimeout(folderTimer);
    folderTimer = setTimeout(updateFolder, 200);
  });
  folderObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  updateFolder();

  return {
    path: () => folderPath,
    showSize: showFolderSize,
    dispose: () => {
      folderObserver.disconnect();
      clearTimeout(folderTimer);
    },
  };
}

/**
 * Linkex の共有ページのパンくずを読み、今開いているフォルダの名前の並びを返す。
 * いちばん上（区切りが無い）・分からないときは null（どちらもフォルダ用のボタンは出さない）。
 * パンくずは区切りの印（icon-breadcrumb_slash）で並んでいる。見えている分は深いと途中が「…」になるが、
 * 幅を測るための見えない写しに全段が入っているので、区切りを持つ並びをすべて拾い、crumbPath で選ぶ
 */
function readCrumbs(): string[] | null {
  const parents = new Set<Element>();
  for (const slash of document.querySelectorAll('.icon-breadcrumb_slash')) {
    if (slash.parentElement) parents.add(slash.parentElement);
  }
  const lists: string[][] = [];
  for (const parent of parents) {
    const names = Array.from(parent.children)
      // 名前の段だけ（区切りの印・省略の印・幅を測るための見えない部品は除く）
      .filter(
        (el) =>
          !el.classList.contains('icon-breadcrumb_slash') && !el.classList.contains('invisible') && el.childElementCount === 0,
      )
      .map((el) => el.textContent ?? '');
    if (names.length > 0) lists.push(names);
  }
  return crumbPath(lists);
}
