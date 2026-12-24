import { defineConfig } from 'wxt';

// manifest.json はビルドの時にここから作る（version は package.json から取る）。
// background・コンテンツスクリプト・画面の設定は、それぞれ src/entrypoints/ のファイルに書いてある
export default defineConfig({
  srcDir: 'src',
  // アイコンなど、そのまま出力にコピーするファイル
  publicDir: 'public',
  // 自動 import は使わない（どこから来た関数かをファイルの中で見えるようにする）
  imports: false,
  manifest: {
    name: 'Linkex JD2 Manager',
    description: 'Linkexの共有ファイルを自分のストレージ経由でJDownloader 2に渡すダウンローダー',
    // 使う API で足りるのは 116（runtime.getContexts）から。gofile-jd2-manager と同じ 120 にそろえる
    minimum_chrome_version: '120',
    // 権限を変えたら scripts/check-manifest.mjs も直す
    permissions: [
      'storage',
      'unlimitedStorage',
      'scripting',
      'alarms',
      'notifications',
      'contextMenus',
      'activeTab',
      'declarativeNetRequestWithHostAccess',
      'offscreen',
    ],
    host_permissions: [
      'https://www.linkex.io/*',
      'https://linkex.io/*',
      'https://l2e.click/*',
      'https://www.l2e.click/*',
      // ダウンロードURLの配信元（名前に拡張子が無いとき、先頭だけ読んで中身の種類を調べる）
      'https://*.fastspeedcdn.com/*',
      'https://*.getvideo.tools/*',
      'http://127.0.0.1/*',
      'http://localhost/*',
    ],
    icons: { '16': 'icons/icon-16.png', '32': 'icons/icon-32.png', '48': 'icons/icon-48.png', '128': 'icons/icon-128.png' },
    action: {
      default_title: 'Linkex JD2 Manager',
      default_popup: 'popup.html',
      default_icon: { '16': 'icons/icon-16.png', '32': 'icons/icon-32.png' },
    },
  },
  vite: () => ({
    build: { target: 'es2022', modulePreload: false },
  }),
  zip: {
    artifactTemplate: '{{name}}-v{{version}}.zip',
  },
});
