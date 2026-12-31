// Linkex の共有ページに「キューに追加」のパネルを出す（処理は src/content/share-page.ts）
import { defineContentScript } from 'wxt/utils/define-content-script';
import { startSharePage } from '../content/share-page';

export default defineContentScript({
  // 種類（f：ファイル・d：フォルダや複数・s：共有フォルダ）とドメインの組み合わせは Linkex の側で変わるので、全部を受ける。
  // 右クリックの LINK_PATTERNS（src/background/menus.ts）とそろえる
  matches: [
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
  ],
  runAt: 'document_idle',
  main: startSharePage,
});
