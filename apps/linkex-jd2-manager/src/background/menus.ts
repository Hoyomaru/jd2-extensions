import { extractShareUrls } from '../shared/share-url';
import { addedText, startAfterAdd } from './add-links';
import { enqueueShares } from './enqueue';
import { inBackground } from './store';
import { notify } from './notify';
import { errorText } from '../shared/error-text';

/** 共有ページのパネル（src/entrypoints/content.ts の matches）とそろえる */
const LINK_PATTERNS = [
  'https://www.linkex.io/f/*',
  'https://www.linkex.io/d/*',
  'https://www.linkex.io/s/*',
  'https://linkex.io/f/*',
  'https://linkex.io/d/*',
  'https://linkex.io/s/*',
  'https://l2e.click/f/*',
  'https://l2e.click/d/*',
  'https://l2e.click/s/*',
  'https://www.l2e.click/f/*',
  'https://www.l2e.click/d/*',
  'https://www.l2e.click/s/*',
];

/** 右クリックメニューを作る（インストール・更新のたびに作り直す） */
export function createMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'add-link',
      title: 'Linkex JD2 Manager のキューに追加',
      contexts: ['link'],
      targetUrlPatterns: LINK_PATTERNS,
    });
    chrome.contextMenus.create({
      id: 'add-selection',
      title: '選んだ文字の中のLinkexリンクをキューに追加',
      contexts: ['selection'],
    });
  });
}

export function setupMenuClicks(): void {
  chrome.contextMenus.onClicked.addListener((info) => {
    const text = info.menuItemId === 'add-link' ? (info.linkUrl ?? '') : (info.selectionText ?? '');
    inBackground('右クリックメニューからの追加', addFromMenu(text));
  });
}

async function addFromMenu(text: string): Promise<void> {
  const urls = extractShareUrls(text);
  if (urls.length === 0) {
    await notify('menu-add', 'Linkexのリンクが見つかりません', '選んだ部分に共有リンクが含まれていませんでした');
    return;
  }
  try {
    const r = await enqueueShares(urls.join('\n'));
    const parts = [addedText(r)];
    const started = r.added > 0 ? await startAfterAdd() : null;
    if (started) parts.push(started);
    await notify('menu-add', `リンク ${urls.length}件をキューへ`, parts.join('・'));
  } catch (e) {
    await notify('menu-add', 'キューに追加できませんでした', errorText(e));
  }
}
