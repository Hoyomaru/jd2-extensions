# CLAUDE.md — jd2-extensions

2つの MV3 拡張機能をまとめたリポジトリ。触る前に、その拡張機能の手引きを読む。

- `apps/linkex-jd2/CLAUDE.md`
- `apps/gofile-jd2-manager/CLAUDE.md`

## 進め方

- main へ直接 push しない（ルールセットで止まる）。ブランチを切って PR を作る。
- npm のコマンドは、それぞれの `apps/<名前>/` の中で動かす。確かめるコマンドは各 CLAUDE.md にある。
- 必須のチェックは `linkex-jd2 check`・`linkex-jd2 latest-node`・`linkex-jd2 e2e`・`gofile-jd2-manager check (24.x)`・`gofile-jd2-manager check (26.x)`・`gofile-jd2-manager e2e`。すべて通ると auto-merge でマージされる（`gh pr merge --auto --squash`）。
- 必須のチェックがあるので、CI を変えた場所で絞らない（動かないチェックは「待ち」のまま残る）。
- squash でマージされ、PR のタイトルと本文がそのままコミットになる。タイトルは「領域：何をするか（補足）」、本文は「## 内容」と「## 確かめたこと（手元）」。領域は `linkex`・`gofile`・`共通`・`CI` など。
- 文章（README・コメント・PR・画面のエラー文）は日本語で、むずかしい言葉を避けて書く。
- タグは `<拡張機能の名前>-v<版>`。配布は、移設が落ち着くまで元の2つのリポジトリの Releases で続ける。

## 決めたこと

- 拡張機能は2つのまま保つ。1つに統合しない。
- manifest に `key` を足さない（今の利用者の拡張 ID が変わり、設定や記録が見えなくなる）。
- `jdLinkState` を `Math.max` に統一しない（Gofile 側で途中切れを見逃す）。
- 拡張子の2つのリストは統合しない（役割が違う）。
- `checkJdUrl` の空欄の扱いの差は残す。`allowRemote` は足さない。
- IndexedDB へは移さない。
