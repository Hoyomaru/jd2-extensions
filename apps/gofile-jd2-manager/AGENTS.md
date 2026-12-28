# AGENTS.md — gofile-jd2-manager

JD2 の対応サイトのリンクを JD2 へ送り、GoFile のタブを整理する Chrome / Edge 拡張（TypeScript・WXT・MV3）。
画面の名前は「JD2 Link Manager」（v0.17.0 までは Gofile JD2 Manager）。フォルダ・タグ・内部の名前は `gofile-jd2-manager` のまま変えない。
使い方は `docs/`（目次は `docs/README.md`）、判定のしくみと安全のための決まりは `docs/detection.md`、テストは `docs/dev/development.md`、ファイルの置き場所は `docs/dev/architecture.md` にある。触る前にそこを読む。

## 確かめるコマンド

変えたら push の前にこれを通す（CI と同じもの）。

```
npm run check      # lint・型チェック・単体テスト（Vitest）・E2E（Playwright）。約 18 秒
npm test           # 単体テストだけ
npm run e2e        # ビルドして E2E だけ（初回は npx playwright install chromium）
```

## 進め方

- main へ直接 push しない（ルールセットで止まる）。ブランチを切って PR を作る。
- 必須のチェックとマージのしかたは、リポジトリの一番上の `AGENTS.md` にある。
- squash でマージされ、PR のタイトルと本文がそのままコミットになる。タイトルは「領域：何をするか（補足）」、本文は「## 内容」と「## 確かめたこと（手元）」。
- Dependabot の PR は、メジャー以外は CI が通れば自動でマージされる（`../../.github/workflows/dependabot-auto-merge.yml`）。
- 文章（README・コメント・PR）は日本語で、むずかしい言葉を避けて書く。
- リリースは `package.json` の version を上げてコミットし、`gofile-jd2-manager-v<版>` のタグを push する（下書きの Release に ZIP が付く。下書きができたら、ZIP が付いているのを確かめて AI のエージェントが `gh release edit gofile-jd2-manager-v<版> --draft=false` で公開してよい）。

## 気をつけること

- background で chrome API を呼ぶ処理とリスナーの登録は、すべて `main()` の中に書く。`src/background/` のモジュールも、読み込んだだけでは chrome API を呼ばない（WXT がビルド中に entrypoint を読み込むため）。
- GoFile の画面の見分け方（URL・タイトル・見出し・文言・パスワード欄の目印）は `src/utils/gofile.ts` にだけ書く。直す前に `tests/gofile.test.ts` に今の GoFile の形の例を足す。
- Gofile のほかのサイトは、JD2 のプラグインの一覧（`src/utils/sites.ts`）で見分ける。**サイトごとのコードは書かない**。送って見届けるだけにし、`done` には入れない（`done` は Gofile のタブを閉じるための記録）。サイトの `host_permissions` は足さず、ボタンを出す許可は `optional_host_permissions` から頼む。
- ページの中のボタン（`page-button.ts`）から届いた中身で、何を送るかを決めない。background がタブの URL で決める。
- 履歴（`log`）と済み（`done`）の読み書きは background の列（`withLog`）でだけ行い、書くのは `src/background/log.ts` と `done.ts` だけ。ポップアップと設定の画面は storage.local に直接書かず、メッセージで頼む（テストで見張っている）。
- background が使う chrome API を増やしたら、`tests/fake-chrome.ts` にも足す。
- 単体テストは作り物の時計（`tests/fake-clock.ts` の `useSteppedClock`）で進める。fake-chrome の storage は `setImmediate` で非同期なので、それも作り物にしないと時計を進めても処理が追いつかない。
- テストの `waitFor` には、確かめたい最後の状態を書く（途中の目印で止めない）。時計を進めている間の `setImmediate` は 1 ミリ秒ずつ後ろに回るので、時計の区切りが処理の途中に来るとそこで止まり、負荷が高い時だけまれに落ちる（#23 で直した例）。
- ポップアップは、たたんだ形で高さ 600px までに収める。欄や履歴を開いて超えた分は、箱の中でなくポップアップ全体をスクロールさせる（どちらも E2E が見張っている）。
- 権限は最小限にする（`tabs` 権限は使わない）。権限を変えたら `docs/permissions.md` の表も直す。
- JD2 へ送る画面（v0.11.0 で gofile-jd2 から移したもの）は、Gofile のページの MAIN world（`src/page/`）とブリッジ（`src/entrypoints/jd2-bridge.content.ts`）に分かれている。MAIN world では chrome API を使えないので、頼みはブリッジ経由で background（`src/background/send.ts`）に送る。頼みの種類を足したら `src/utils/cnl.ts` の `PAGE_REQUESTS` にも足す（ブリッジはそれ以外を通さない）。
- 送信履歴（`sendHistory`）・未送信（`unsent`）・ページで入れたパスワード（`pagePasswords`）を storage.local に書くのは `send.ts` だけ。ブリッジとページの中の画面は storage に書かない（テストで見張っている）。
- Gofile の内部（FileManager・DOM・`/js/ui/*.js`）を読む処理は `src/page/gofile-fm.ts` の `gofile` オブジェクトにまとめる。新しい依存点を足したら、docs/dev/dependencies.md の「Gofile への依存点」の表と `scripts/check-gofile.mjs`（週次の点検）も直す。
- E2E の作り物の Gofile は `Fm…` のフォルダだけ FileManager と画面部品を持つ。見た目や Gofile 自身との組み合わせは実際のページで確かめる（PR の「確かめたこと」に書く）。
