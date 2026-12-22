// 裏の埋め込みページの中で drive-frame より先に動き、親がこの拡張機能かの印を付ける（処理は src/content/drive-frame-id.ts）
import { defineContentScript } from 'wxt/utils/define-content-script';
import { markOwnFrame } from '../content/drive-frame-id';

export default defineContentScript({
  matches: ['https://www.linkex.io/drive/*'],
  runAt: 'document_end',
  allFrames: true,
  main: markOwnFrame,
});
