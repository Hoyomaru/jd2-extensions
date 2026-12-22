// 固定タブ・共有ページの中で動かす処理（処理は src/content/linkex-page.ts）。
// Service Worker が chrome.scripting.executeScript の files で入れる
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { installLinkexPage } from '../content/linkex-page';

export default defineUnlistedScript(() => installLinkexPage());
