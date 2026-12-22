// Linkex の共有ページに「キューに追加」のパネルを出す（処理は src/content/share-page.ts）
import { defineContentScript } from 'wxt/utils/define-content-script';
import { startSharePage } from '../content/share-page';

export default defineContentScript({
  matches: ['https://www.linkex.io/f/*', 'https://linkex.io/f/*', 'https://l2e.click/d/*', 'https://www.l2e.click/d/*'],
  runAt: 'document_idle',
  main: startSharePage,
});
