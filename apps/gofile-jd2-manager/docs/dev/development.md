# ビルドとテスト

コマンドは `apps/gofile-jd2-manager/` の中で動かします。

TypeScript と [WXT](https://wxt.dev/)（拡張機能のビルドツール）で書いています。Node.js 24 以上が必要です。

```sh
npm ci              # 依存を入れる（.wxt/ に型の設定も作る）
npm run build       # .output/chrome-mv3/ にビルドする
npm run typecheck   # 型チェック
npm test            # 単体テスト（Vitest）
npm run e2e         # ビルドしてから E2E テスト（Playwright）
npm run lint        # lint と書式を確かめる（Biome。直しはしない）
npm run format      # 書式をそろえ、安全に直せる lint の指摘を直す
npm run check       # lint・型チェック・単体テスト・E2E をまとめて
```

## 開発中に読み込むフォルダ

「パッケージ化されていない拡張機能を読み込む」で選ぶフォルダです。

| 使い方 | コマンド | 読み込むフォルダ |
| --- | --- | --- |
| 直したら手で作り直す | `npm run build`（直したら build し直して ↻） | `.output/chrome-mv3` |
| 直すたびに作り直す | `npm run dev`（止めるまで動き続ける） | `.output/chrome-mv3-dev` |

- `npm run dev` はブラウザを自動では開きません（web-ext を入れていないため）。最初の 1 回は自分で読み込んでください
- 読み込むフォルダが変わると Chrome は別の拡張機能として扱うので、設定・履歴・済みの記録はフォルダごとに別です（`chrome-mv3` と `chrome-mv3-dev` も別）
- 普段使う分は、開発フォルダからではなく、[Releases の ZIP を展開した別のフォルダ](../install.md)から読み込んでください。`.output/chrome-mv3` は `npm run build` や `npm run e2e` のたびに中身が変わるので、普段使う分まで作りかけの版になってしまいます
- 開発用の分と普段使う分を両方オンにしておくと、どちらも同じ Gofile のタブを閉じようとします。使わないほうは `chrome://extensions` でオフにしてください
- v0.7.2 まではリポジトリのフォルダをそのまま読み込めましたが、今はリポジトリの直下に `manifest.json` がないので、その読み込みは使えません。`.output/chrome-mv3` を読み込み直してください（別の拡張機能として扱われるので、記録は前の読み込みから引き継がれません）

## 書くときの決まり

- background で chrome API を呼ぶ処理とリスナーの登録は、すべて `main()` の中に書きます（WXT はビルドの時に entrypoint のファイルを読み込むので、外に書いた処理はビルド中にも動いてしまいます）。`src/background/` のモジュールも、読み込んだだけでは chrome API を呼ばないようにしてください
- Gofile の画面の文言が変わると不存在判定が動かなくなります。判定の決まり（URL・タイトル・見出し・Too many requests の文言・パスワード入力欄の目印）はすべて `src/utils/gofile.ts` にあるので、そこだけを直してください
  - 直す前に、`tests/gofile.test.ts` に今の Gofile の形の例を足しておくと、直したあとに前の形を壊していないかも確かめられます
- 履歴（`log`）と済み（`done`）の読み書きは background の 1 本の列（`withLog`）でだけ行い、書くのは `src/background/log.ts` と `done.ts` だけです。ポップアップと設定の画面からは storage.local に直接書かず、メッセージで background に頼みます（テストで見張っています）

## テスト

- `tests/gofile.test.ts`：URL・タイトル・画面の判定、URL の一覧の読み取り、共通の値
- `tests/background.test.ts`：background を Node で動かすテスト。chrome API は `tests/fake-chrome.ts` の作り物（storage はメモリ、タブは配列）に置き換え、メッセージを送ってタブや storage がどう変わるかを見ます。background が使う chrome API を増やした時は、`fake-chrome.ts` にも足してください
- `tests/e2e/`：ビルドした拡張機能を Playwright の Chromium に入れて動かすテスト。gofile.io への要求は作り物のページ（`tests/e2e/fake-gofile.mjs`）で返し、JD2 は 127.0.0.1 に立てた作り物（`tests/e2e/fake-jd2.mjs`。本物と同じく Origin 付きは断る）を使い、ほかの要求と名前解決は止めるので、外へは通信しません。この PC で本物の JD2 が動いていても、そのポート（3128 と 9666）は止めるのでつなぎません。初めて動かす時は `npx playwright install chromium` でブラウザを入れてください。`HEADED=1` を付けると画面を出して動かします
  - テストごとに新しい Chromium を起動します（`extension.spec.mjs`）。起動と終了が CPU のほとんどを占めるので、ポップアップと設定の画面の中だけで済むテストは `popup.spec.mjs` に書き、1 つの Chromium で続けて動かします。どちらに書くかの目安は `popup.spec.mjs` の先頭にあります
  - 作り物の Gofile ページの `Fm…` のフォルダに FileManager と画面部品（`/js/ui/*.js`）の作り物があり、ツールバーから作り物の JD2（`fake-jd2.mjs`。Click'n'Load も受ける）へ送るまでを確かめます。見た目や Gofile 自身との組み合わせは、実際の Gofile のページで確かめてください（PR の「確かめたこと」に書く）
- `tests/send.test.ts`：background の送る・未送信・送り直し・履歴（Click'n'Load も `tests/fake-chrome.ts` の作り物の JD2 を使います）
- `tests/cnl.test.ts`：送る時の決まりごと（`src/utils/cnl.ts`）。`tests/jd2.test.ts`：落とし終えたかの判定（`src/utils/jd2.ts`）。`tests/serial-queue.test.ts`：処理の列。`tests/check-gofile.test.mjs`：[依存点の点検](dependencies.md#点検)の判定

## lint と CI

- lint と書式は [Biome](https://biomejs.dev/) で見ます（設定は `biome.json`。linkex-jd2-manager とそろえています）。指摘が誤りのときは、その行に `biome-ignore` と理由を書きます
- GitHub に push すると、CI（`.github/workflows/ci.yml`）で lint と書式・型チェック・単体テスト（Node 24・26）・ビルド・manifest のチェック・E2E が走ります

## リリース

- リリース：`package.json` の version を上げてコミットし、拡張機能の名前と版のタグ（例：`gofile-jd2-manager-v0.8.0`）を付けて push すると、`.github/workflows/release.yml` が ZIP（`gofile-jd2-manager-v<版>.zip`。中にはビルドした拡張機能のファイルだけが入ります）を作って「下書き」の Release に付けます。ZIP が付いているのを確かめてから公開します（GitHub の画面か `gh release edit gofile-jd2-manager-v<版> --draft=false`）。手元で作るなら `npm run zip`（`.output/` にできます）

## アイコン

- アイコン（`src/public/icons/`）は PowerShell のスクリプトで作りました。作り直す時は、リポジトリの直下で `git restore --source=gofile-jd2-manager-v0.5.0 tools/make-icons.ps1` を実行して取り出し、`pwsh tools/make-icons.ps1` を実行します（Windows）。できた `icons/` の中身を `apps/gofile-jd2-manager/src/public/icons/` に移したら、直下の `tools/` と `icons/` は消してください
