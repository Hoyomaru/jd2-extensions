# AGENTS.md — jd2-extensions

2つの MV3 拡張機能をまとめたリポジトリ。触る前に、その拡張機能の手引きを読む。

- `apps/linkex-jd2-manager/AGENTS.md`
- `apps/gofile-jd2-manager/AGENTS.md`
- 共通の部品は `packages/jd2-common/`（下の「共通の部品」）
- リンクの受け口は `tools/link-inbox/`（Python の標準ライブラリだけ。確かめるコマンドは、その中で `python -m unittest`）。JD2 の操作とスリープは `jd.py`。ファイルの名前は画面に渡さず、消す操作は足さない。`inbox.py` と拡張機能のやりとりを変えたら、`packages/jd2-common/src/inbox.ts` と `apps/linkex-jd2-manager/tests/support/fake-inbox.ts` もそろえる
- 手元にあるファイルから「ダウンロード済みの記録」を作る道具は `tools/linkex-owned/`（Python の標準ライブラリだけ。確かめるコマンドは、その中で `python -m unittest`）。ファイルは読むだけにし、名前と場所をどこにも出さない。記録は拡張機能のフォルダに置き、`owned-files.ts` が取り込む。その形か `records-io.ts` の書き出しの形を変えたらそろえる

## 進め方

- main へ直接 push しない（ルールセットで止まる）。ブランチを切って PR を作る。
- npm のコマンドは、それぞれの `apps/<名前>/` の中で動かす。確かめるコマンドは各 AGENTS.md にある。
- 必須のチェックは `linkex-jd2-manager check`・`linkex-jd2-manager latest-node`・`linkex-jd2-manager e2e`・`gofile-jd2-manager check (24.x)`・`gofile-jd2-manager check (26.x)`・`gofile-jd2-manager e2e`。すべて通ると auto-merge でマージされる（`gh pr merge --auto --squash`）。
- 必須のチェックがあるので、CI を変えた場所で絞らない（動かないチェックは「待ち」のまま残る）。main への push だけは、PR で確かめた中身と同じなら飛ばす（`ci.yml` の `already-tested`。手で全部を動かすなら `gh workflow run ci.yml`）。
- squash でマージされ、PR のタイトルと本文がそのままコミットになる。タイトルは「領域：何をするか（補足）」、本文は「## 内容」と「## 確かめたこと（手元）」。領域は `linkex`・`gofile`・`共通`・`CI` など。
- 文章（README・コメント・PR・画面のエラー文）は日本語で、むずかしい言葉を避けて書く。
- 使う人に見える変更をしたら、その拡張機能の `CHANGELOG.md` の「未リリース」に書く。版を出すときに版の欄へ移し（末尾にある版のリンクも足す）、Release の説明はその欄から作る。
- 画面を直すときは、`style.css`（linkex は `src/ui/`、gofile は `src/entrypoints/popup/`）の先頭にある「決まりごと」に合わせる（札は手当てが要るときだけ・オンとオフはスイッチで変えたらすぐ保存・箱の中だけのスクロールを作らない、など）。2つの拡張機能で同じ内容にそろえる。
- 文書は2つの拡張機能で同じ形にそろえる（置き場所の表は `CONTRIBUTING.md`）。README は入口だけにし、くわしい話は `docs/`、開発の話は `docs/dev/` に書く。画面の画像は作り物のデータで撮り、名前に版を入れる。
- タグは `<拡張機能の名前>-v<版>`。配布はこのリポジトリの Releases で行う（元の2つのリポジトリでは、もう配布しない）。「Latest」の印は2つで1つしか付かないので、案内には `releases/latest` を使わず、`releases?q=<拡張機能の名前>&expanded=true` を使う。

## 手元での確かめ方（CPU とメモリを使いすぎない）

E2E は Chromium を何度も立ち上げるので、このリポジトリでいちばん重い。CPU が 100% になると Chromium の終了が数十秒止まり、直した所と関係なく時間切れで失敗するおそれがある。

- 直している間は、関係するテストだけを動かす。単体は `npm test -- tests/<名前>.test.ts`、E2E は `npm run e2e -- -g <テストの名前の一部>`（空白の入らない言葉にする）。
- E2E を全部動かすのは、push の前に1回でよい（gofile の `npm run check` は E2E も全部動かす）。失敗したら、まず `-g` でその1件だけを動かす。
- 2つの拡張機能の E2E を同時に動かさない。ほかの重い処理（別の作業のビルドなど）が動いている間も避ける。
- 文書だけを変えたときは、手元で E2E を動かさない（CI で動く）。

## 待っている間に手を止めない（AI のエージェント向け）

- 1 つの応答に並べた fastsh の呼び出しは、1 つずつ順に動く（同時に動くのは `run_batch` の中だけ）。E2E・CI の完了待ち・`session` の `wait_for` のような長い待ちと、ファイルを読むだけの呼び出しを並べない。0.1 秒で済む読み取りが、待ちが終わるまで返ってこない。
- 1 分を超えそうな処理は、`session` の `start` を `wait_for` なしで出して先へ進み、結果が要るときに `read` で受け取る（動いている間の重い処理は、上の「手元での確かめ方」のとおり避ける）。
- PR の CI（約 1 分）を待つ `gh pr checks --watch` や `sleep` のくり返しも、同じように `session` で動かす。次の作業がその結果を使うときだけ、終わるのを待つ。

## 共通の部品（packages/jd2-common）

- 2つの拡張機能で動きに差のない部品だけを置く（JD2 の呼び直し、Origin を外す規則、一覧で頼む項目など）。似ていても動きが違うものは、それぞれの `apps/` に残す。
- `chrome`・`browser` に触らない関数だけを書く。相対パスで読み込み、依存は足さない（`package.json` を持たない）。
- 変えたら両方の拡張機能の確かめるコマンドを通す。lint は linkex-jd2-manager の `npm run check`、テストは `apps/linkex-jd2-manager/tests/jd2-common.test.ts`・`self-update.test.ts`・`inbox.test.ts` にまとめてある。

## 決めたこと

- 拡張機能は2つのまま保つ。1つに統合しない。
- manifest に `key` を足さない（今の利用者の拡張 ID が変わり、設定や記録が見えなくなる）。
- `jdLinkState` を `Math.max` に統一しない（Gofile 側で途中切れを見逃す）。
- 拡張子の2つのリストは統合しない（役割が違う）。
- `checkJdUrl` の空欄の扱いの差は残す。`allowRemote` は足さない。
- IndexedDB へは移さない。
- `linkex-jd2-manager` の内部の名前（`__linkexJd2…`・`linkex-jd2-panel`・書き出しファイルの `linkex-jd2/downloaded-hashes` など）は、前の名前のまま変えない（前の版の記録や、開いたままのページと合わなくなる）。
