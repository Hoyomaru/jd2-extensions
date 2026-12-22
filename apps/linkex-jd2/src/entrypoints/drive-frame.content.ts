// 裏の埋め込みページ（offscreen.html の iframe）の中で動き、Linkex の API を呼ぶ（処理は src/content/drive-frame.ts）
import { defineContentScript } from 'wxt/utils/define-content-script';
import { startDriveFrame } from '../content/drive-frame';

export default defineContentScript({
  matches: ['https://www.linkex.io/drive/*'],
  runAt: 'document_idle',
  allFrames: true,
  world: 'MAIN',
  main: startDriveFrame,
});
