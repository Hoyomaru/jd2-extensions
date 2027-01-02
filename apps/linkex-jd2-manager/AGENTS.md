# AGENTS.md — linkex-jd2-manager

Linkex の共有ファイルを JDownloader 2 で落とすまで見届ける Edge 拡張（TypeScript・WXT・Biome・MV3）。
使い方は `docs/`（目次は `docs/README.md`）、ビルドとテストは `docs/dev/development.md`、しくみ（各ファイルの役割）は `docs/dev/architecture.md` にある。触る前にそこを読む。

## 確かめるコマンド

変えたら push の前にこれを通す（CI と同じ並び。数秒で終わる）。

```
npm run check && npm run typecheck && npm test && npm run build
```

Service Worker・裏の埋め込みページ・JD2 とのやり取りを変えたら `npm run e2e` も通す（CI の `e2e` でも動く）。
偽の Linkex・JD2 は `tests/support/` にあり、結合テストと E2E で共用している。

`npm run check` は Biome の lint と書式を見るだけ（直さない）。書式を直すのは `npm run format`。

## 進め方

- main へ直接 push しない（ルールセットで止まる）。ブランチを切って PR を作る。
- 必須のチェックとマージのしかたは、リポジトリの一番上の `AGENTS.md` にある。
- squash でマージされ、PR のタイトルと本文がそのままコミットになる。タイトルは「領域：何をするか（補足）」、本文は「## 内容」と「## 確かめたこと（手元）」。
- Dependabot の PR は、メジャー以外は CI が通れば自動でマージされる（`../../.github/workflows/dependabot-auto-merge.yml`）。
- 文章（README・コメント・PR・画面のエラー文）は日本語で、むずかしい言葉を避けて書く。
- 版を上げるときは `package.json` だけを直す（`manifest.json` の版はここから作る）。`linkex-jd2-manager-v<版>` のタグを push すると、下書きの Release に zip が付く。

## 気をつけること

- テストは Vitest で動かす（`import { test } from 'vitest'`）。確かめる文は `node:assert/strict` を使う。
- 入り口は `src/entrypoints/` に薄く書き、処理は `src/background/`・`src/content/` に置く。WXT がビルド中に入り口を読み込むので、`chrome` や `document` に触る処理は、入り口から呼ぶ関数（`startBackground`・`startSharePage` など）の中に書く。イベントの登録は `startBackground` の中で待たずに行う。
- `linkex-bridge.ts` の関数は Linkex のページの中で動く。Service Worker からは型だけを import し、`runInLinkexTab`・`callLinkexPage` に名前を渡して呼ぶ。関数を足したら `src/content/linkex-page.ts` の一覧にも足す。
- `executeScript` に `func` で渡す関数（`pageReady`・`diagnoseStall` など）は文字列にして送られるので、関数の外の変数や関数を使わない。
- Linkex の作り（API のパス・ページの部品・localStorage の形・画面のクラス）に頼る所を足したら、docs/dev/dependencies.md の「Linkex への依存点」の表と `scripts/check-linkex.mjs`（週次の点検）も直す。
- 権限やスクリプトを入れるページを変えたら、`scripts/check-manifest.mjs` と `docs/permissions.md` の表も直す。
- キューは `queue:0`・`queue:1`…に分けて保存している。画面から読むときは `src/shared/queue-chunks.ts` の `watchQueue` を使い、キーを直接読まない。書くのは `store.ts` だけ。かたまりの数・中身・印（`queueRev`）は、1回の `set` でまとめて書く（`writeChunks`。印を変えずに書くと、古い要約が使われて件数や見届けがずれる）。
- `peekQueue` が返すキューは写しではないので、中身を書き換えない。何万件もあるので、見るだけのために全体を写さない。
- Service Worker が起きるたびに通る処理（1分ごとの見回り・アイコンの件数など）で `peekQueue` を使わない。止まっている間も1分ごとに全体を読むことになる。件数と落としている件は `peekGlance`・`peekInJd2` で見る（しくみは `src/shared/glance.ts`）。
- ダウンロード済みの記録も2つのキーに分けている。読むときは `src/shared/hash-store.ts` の `readStoredHashes`・`watchHashes` を使い、キーを直接読まない。
- 1 件の状態の移り方（失敗の数え方・再試行・外す）は `src/shared/item-transitions.ts` の純粋な関数に置き、テストで確かめる。段階の結果を書くときは `store.ts` の `updateIfSameStage`・`updateIfNotReset` を使う。
- メッセージの種類を足したら `src/shared/message-guard.ts` も直す。共有ページのパネルから Linkex の呼び出しや設定の書き換えを受けないこと。トークンやログイン情報の値をページから外へ出さないこと。
- `private/`（調査メモ・やり取り）と `docs/superpowers/`（作業中の設計メモ）はコミットしない（`.gitignore` 済み）。
- ビルドし直したら、拡張機能の一覧で「再読み込み」し、開いている共有ページも読み込み直す。
