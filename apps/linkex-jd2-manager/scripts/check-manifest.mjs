// ビルドした manifest.json（.output/chrome-mv3）を確かめる。CI で npm run build のあとに動かす。
// - 書いてあるファイルが出力にあるか（コードから開く専用ページ・裏のページと、固定タブに入れるスクリプトも）
// - 版が package.json とそろっているか
// - 権限と、スクリプトを入れるページが増えていないか（増やす時は、ここも直す）
// - key が入っていないか（足すと拡張 ID が変わり、今の利用者の設定や記録が見えなくなる）
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || '.output/chrome-mv3';
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const same = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...b].sort());

const files = [
  m.background?.service_worker,
  m.action?.default_popup,
  'dashboard.html',
  'offscreen.html',
  'linkex-page.js',
  ...(m.content_scripts || []).flatMap((c) => [...(c.js || []), ...(c.css || [])]),
  ...Object.values(m.icons || {}),
  ...Object.values(m.action?.default_icon || {}),
].filter(Boolean);
const missing = files.filter((f) => !fs.existsSync(path.join(dir, f)));
if (missing.length) fail(`見つからないファイル: ${missing.join(', ')}`);

if (m.version !== pkg.version) fail(`package.json (${pkg.version}) と manifest.json (${m.version}) の版が違います`);
if ('key' in m) fail('manifest.json に key があります（拡張 ID が変わるので入れない）');

const lists = {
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
    'https://*.fastspeedcdn.com/*',
    'https://*.getvideo.tools/*',
    'http://127.0.0.1/*',
    'http://localhost/*',
  ],
  optional_permissions: [],
  optional_host_permissions: [],
};
for (const [name, want] of Object.entries(lists)) if (!same(m[name], want)) fail(`${name} が変わっています: ${m[name]}`);

// コンテンツスクリプト：[ファイル, 動く時, すべてのフレームか, 動く場所, ページ]
const scripts = [
  [
    'content-scripts/content.js',
    'document_idle',
    false,
    'ISOLATED',
    [
      'https://l2e.click/d/*',
      'https://l2e.click/f/*',
      'https://l2e.click/s/*',
      'https://linkex.io/d/*',
      'https://linkex.io/f/*',
      'https://linkex.io/s/*',
      'https://www.l2e.click/d/*',
      'https://www.l2e.click/f/*',
      'https://www.l2e.click/s/*',
      'https://www.linkex.io/d/*',
      'https://www.linkex.io/f/*',
      'https://www.linkex.io/s/*',
    ].join(' '),
  ],
  ['content-scripts/drive-frame-id.js', 'document_end', true, 'ISOLATED', 'https://www.linkex.io/drive/*'],
  ['content-scripts/drive-frame.js', 'document_idle', true, 'MAIN', 'https://www.linkex.io/drive/*'],
];
const found = (m.content_scripts || []).map((c) => [
  c.js.join(' '),
  c.run_at ?? 'document_idle',
  c.all_frames ?? false,
  c.world ?? 'ISOLATED',
  [...c.matches].sort().join(' '),
]);
if (!same(found.map(String), scripts.map(String))) fail(`content_scripts が変わっています: ${JSON.stringify(found)}`);

console.log(`manifest.json ok: v${m.version}（ファイル ${files.length} 個）`);
