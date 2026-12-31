# 開発メモ

このリポジトリを直す人のための手引きです。使い方は [README](README.md) から、それぞれの拡張機能のページを見てください。AI のエージェント向けの決まりは [AGENTS.md](AGENTS.md) と、`apps/` の下のそれぞれの `AGENTS.md` にあります（`CLAUDE.md` は Claude Code がそれを読むための 1 行だけ）。

## ファイル

| ファイル | 内容 |
| --- | --- |
| `apps/linkex-jd2-manager/` | Linkex JD2 Manager |
| `apps/gofile-jd2-manager/` | JD2 Link Manager（v0.17.0 までは Gofile JD2 Manager。フォルダとタグの名前は前のまま） |
| `packages/jd2-common/` | 2 つで動きに差のない部品。両方から相対パスで読み込む |
| `tools/link-inbox/` | リンクの受け口（Python）。iPhone などから送ったリンクをためて、2 つの拡張機能に渡す。JD2 の様子を見て動かす画面もある |
| `tools/linkex-owned/` | 手元にあるファイルの記録作り（Python）。前からあるファイルを、Linkex JD2 Manager が省けるようにする |
| `docs/` | リポジトリ全体の経緯（`history.md`）と、README のバナー |
| `.github/` | CI・リリース・定期点検の workflow、Issue のフォーム、安全にかかわる不具合の知らせ方 |

2 つの拡張機能は、`apps/` の下でそれぞれ独立して動きます（`package.json` も `package-lock.json` も別々です）。

### 文書の置き場所

どちらの拡張機能も、同じ形にそろえています。

| ファイル | 書くこと |
| --- | --- |
| `README.md` | 入口。何ができるか・注意・ダウンロード・はじめ方・リンクだけ |
| `CHANGELOG.md` | 版ごとの変わったこと。Release の説明はここから作る |
| `docs/README.md` | 使い方のページの目次 |
| `docs/install.md`・`docs/usage.md`・`docs/troubleshooting.md` ほか | 使う人向けの、作業ごとのページ |
| `docs/dev/development.md` | ビルドとテスト |
| `docs/dev/architecture.md` | しくみ（ファイルごとの役割） |
| `docs/dev/dependencies.md` | サイトの作りに頼っている所の表と、その点検 |
| `docs/images/` | 画面の画像。写るデータはすべて作り物にし、名前に版を入れる（`dashboard-2.18.png` なら 2.18 の画面） |

## 準備と確かめ方

Node.js 24 以上を入れておきます（Linkex JD2 Manager だけなら 22.18 以上）。

```
cd apps/linkex-jd2-manager        # または apps/gofile-jd2-manager
npm ci
npm test
```

push の前に通すコマンドは、拡張機能ごとに違います。

- Linkex JD2 Manager：[ビルドとテスト](apps/linkex-jd2-manager/docs/dev/development.md)
- JD2 Link Manager：[ビルドとテスト](apps/gofile-jd2-manager/docs/dev/development.md)

> [!WARNING]
> 開発用に `.output/chrome-mv3` などのフォルダを直接読み込んでいるときは、フォルダの場所を変えないでください。場所が変わると、ブラウザは別の拡張機能として扱い、設定や記録が見えなくなります。

## PR を出す

- main へ直接は push できないので、ブランチを切って PR を作ります。PR のたびに、CI（`.github/workflows/ci.yml`）が両方の拡張機能を確かめます
- squash でマージされ、PR のタイトルと本文がそのままコミットになります
  - タイトルは「領域：何をするか（補足）」。領域は `linkex`・`gofile`・`共通`・`CI` など
  - 本文は「## 内容」と「## 確かめたこと（手元）」
- 使う人に見える変更をしたら、その拡張機能の `CHANGELOG.md` の「未リリース」にも書きます

## 版を出す

1. `package.json` の版を上げ、`CHANGELOG.md` の「未リリース」の中身を、その版の欄に移します。末尾のリンクも、その版の行を足し、「未リリース」の比べる元をその版に変えます
2. PR をマージしたら、そのコミット（main にあるもの。違うと止まります）に、`linkex-jd2-manager-v2.12.0` や `gofile-jd2-manager-v0.13.0` のようなタグを push します
3. `.github/workflows/release.yml` が、ZIP を付けた「下書き」の Release を作ります
4. 説明を `CHANGELOG.md` のその版の欄に差し替え、ZIP が付いているのを確かめてから公開します
