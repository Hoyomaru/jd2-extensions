# しくみ

ファイルの置き場所と役割です。

- `src/entrypoints/background.ts`：service worker の入り口（イベントの登録だけ）
- `src/background/`：service worker の処理を役割ごとに分けたもの
  - `core.ts`：設定・タブの URL・処理の列（`enqueue`・`withLog`）
  - `log.ts`：履歴と済みの記録の読み書き。`close.ts`：タブを閉じて履歴に残す（重複・済みと、手動整理の不存在は、まとめて履歴に書いてから閉じる `closeBatch`）・不存在の報告
  - `dedupe.ts`：重複タブの整理。`done.ts`：ダウンロード済みの記録と、済みのタブを閉じる。JD2 待ち（`jdPending`）の見張り・確かめられなかったもの（`jdDropped`）・見届けずに済みにした数（`unwatched`）も。`auto-clean.ts`：自動の整理をまとめて動かす
  - `jd2.ts`：JD2 のローカル API を呼ぶ（切られたら呼び直す）。`origin-rule.ts`：JD2 へのリクエストの Origin を外す決まり
  - `self-update.ts`：拡張機能のフォルダが新しい版に入れ替わったら、手が空いている時に自分を読み込み直す（決まりは共通の `packages/jd2-common/src/self-update.ts`）
  - `inbox.ts`：リンクの受け口（`tools/link-inbox`）に届いたリンクを JD2 へ送る（アラーム `inbox`。取りに行く決まりは共通の `packages/jd2-common/src/inbox.ts`）
  - `plugins.ts`：JD2 の対応サイトの一覧を、JD2 のローカル API から取ってきて残す（アラーム `plugins`。storage.local の `jdPlugins`・`jdPluginsAt` を書くのはここだけ）
  - `button.ts`：対応サイトのページの右下に出すボタン。許可したサイトのタブにだけ `page-button.js` を入れ、押されたら、そのタブの URL を送る（ページから届いた中身では、何を送るかを決めない）
  - `retry.ts`：Too many requests の再試行。`password.ts`：パスワード待ちの記録
  - `open.ts`：履歴から開き直す・一覧のリンクを待ち行列に入れる。`queue.ts`：待ち行列（storage.local の `openQueue` に残し、上限と間隔を守って開く。読み書きはここだけ）。`menu.ts`：右クリックメニュー
  - `scan.ts`：手動の一括整理。読み込み済みのタブと、再読み込みが要るタブ（休止中・スリープ中）を、2 つの列に分けて同時に確かめる。タブの変化は `background.ts` のリスナーから `tabChanged` で受け取り、届かなくても 0.5 秒ごとに見直す。`status.ts`：ポップアップの状況とアイコンのバッジ。`messages.ts`：メッセージの受け口
  - `notify.ts`：通知（落とし終えた・失敗した・待ちから外した・見届けられない・未送信を送り直した）。種類ごとに 1 つだけ出す
  - `send.ts`：JD2 へ送る（Gofile のページから・ポップアップと右クリックから）・未送信の送り直し（自動はアラーム `cnlResend`）・送信履歴。storage.local の `sendHistory`・`unsent`・`pagePasswords` を書くのはここだけ。`cnl.ts`：JD2 の Click'n'Load（`/jdcheck.js`・`/flashgot`）を呼ぶ
- `src/entrypoints/content.ts`：Gofile のページで動く（不存在・Too many requests・パスワード待ちの検出）
- JD2 へ送る画面は、Gofile のページで 2 つの content script が分担します
  - `src/entrypoints/jd2-page.content.ts`（MAIN world、document_start）：中身は `src/page/`。`jd2-page.ts` がツールバー・ポップアップ・自己診断、`gofile-fm.ts` が Gofile の FileManager と DOM を読む（Gofile の内部を読むのはここだけ）、`bridge-client.ts` がブリッジとのやりとり。MAIN world では chrome API を使えないので、送る・記録を消すなどはブリッジに頼み、記録と設定はブリッジから受け取ります
  - `src/entrypoints/jd2-bridge.content.ts`（ISOLATED world、document_start）：ブリッジ。ページの中の画面が document_start で渡す MessageChannel の口を最初の 1 通だけ受け取り（ページのスクリプトには渡さない）、頼み（`src/utils/cnl.ts` の `PAGE_REQUESTS` だけ）を background に送ります。記録と設定を storage から読んで渡し、変わるたびに渡し直します。storage には書きません
  - background はページからの頼みを、Gofile のページの content script から来たものだけ受け付け、送る URL の形（`https://gofile.io/d/<コード>` と `#file=<ID>` 付き）を確かめてから送ります
- `src/utils/cnl.ts`：JD2 へ送る時の決まりごと（URL の読み取り・保存先・`/flashgot` の本文・送信履歴と前に送ったものの判定・未送信とパスワードの形・ブリッジとの取り決め。`tests/cnl.test.ts`）
- `src/utils/collect-links.ts`：ページの中のリンクと文字を拾う（右クリックメニューとポップアップから、ページに入れて動かす）
- `src/entrypoints/page-button.ts`：対応サイトのページの右下に出すボタン（ビルドすると `page-button.js`）。閉じた shadow root に作り、本物の操作（`isTrusted`）だけを受け付けます
- `src/entrypoints/probe.ts`：手動整理の時にタブへ入れてページを判定する（ビルドすると `probe.js`）
- `src/entrypoints/popup/`：ポップアップ（たたんだ形で高さ 600px までに収め、開いて超えた分は全体をスクロールさせる。E2E テストで見張っています）。見た目の決まりごとは `style.css` の先頭にあります
- `src/entrypoints/options/`：設定の画面（タブで開く。履歴の保存期間・JD2 へ送る設定・JD2 の接続先・済みの記録の書き出し・読み込み・消去）。色と部品はポップアップの `style.css` を使います
- `src/utils/sites.ts`：JD2 の対応サイトの見分け方。JD2 のプラグインが持っている URL の形（Java の正規表現）を JavaScript のものに直して使います。4,000 以上あるので、形の中に書いてあるドメインで先に絞ります。サイトごとの決まりは書きません（例外は、別のドメインを直す `ALIASES` と、一覧を取れない時の `BUILTIN` だけ。`tests/sites.test.ts`）
- `src/utils/gofile.ts`：Gofile の URL と画面の見分け方。`src/utils/settings.ts`：設定の既定値・上限・storage の形。`src/utils/confirm-twice.ts`：2 回押して確定するボタン。`src/utils/jd2.ts`：JD2 で落とし終えたかの判定と、JD2 の接続先の確かめ（`tests/jd2.test.ts`）
- `packages/jd2-common/`（リポジトリの直下）：linkex-jd2-manager と共通の部品（JD2 の呼び直し・Origin を外す規則・JD2 の一覧で頼む項目・重複タブの決まり・処理の列のもと・新しい版への切り替え・リンクの受け口から取ってくる決まり）。相対パスで読み込みます
- `src/public/icons/`：アイコン（そのまま出力にコピーされる）
- `manifest.json` は `wxt.config.ts` とそれぞれの entrypoint から作られます（version は `package.json` から取ります）
- 古い gofile-jd2（ユーザースクリプト）は、ブリッジの印（`<html data-gofile-jd2-manager="1">`）を見て、この拡張機能が入っている時はツールバーを出しません
