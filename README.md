# jd2-extensions

JDownloader 2 と一緒に使う、2つのブラウザ拡張機能（非公式）をまとめて開発するリポジトリです。

| 拡張機能 | 何をするか | 配布場所 |
| --- | --- | --- |
| [linkex-jd2](apps/linkex-jd2/README.md) | Linkex の共有ファイルを JDownloader 2 でまとめてダウンロードする | [Releases](https://github.com/Hoyomaru/jd2-extensions/releases?q=linkex-jd2&expanded=true) |
| [gofile-jd2-manager](apps/gofile-jd2-manager/README.md) | Gofile のページから JDownloader 2 へ送り、いらないタブを整理する | [Releases](https://github.com/Hoyomaru/jd2-extensions/releases?q=gofile-jd2-manager&expanded=true) |

使い方と入れ方は、それぞれの README にあります。2つは別々の拡張機能で、片方だけでも使えます。

## 元のリポジトリとの関係

- もとは [Hoyomaru/linkex-jd2](https://github.com/Hoyomaru/linkex-jd2) と [Hoyomaru/gofile-jd2-manager](https://github.com/Hoyomaru/gofile-jd2-manager) でした。履歴ごと `apps/` の下に移しています。
- 配布もこのリポジトリの [Releases](https://github.com/Hoyomaru/jd2-extensions/releases) に移しました。2つの拡張機能の版が同じ一覧に並ぶので、上の表のリンクから開いてください。これまでの版は、元のリポジトリの Releases に残しています。
- 移す前のコミットの説明にある `#27` のような番号は、元のリポジトリの PR の番号です（このリポジトリの番号ではありません）。
- 元のタグ `v2.10.0` は、ここでは `linkex-jd2-v2.10.0` のように、頭に拡張機能の名前を付けています。
- 移す前のファイルの履歴は、合流のコミットをまたぐので `git log -- apps/linkex-jd2/…` では途切れます。`git log linkex-jd2-v2.10.0 -- src/…` のように、元のタグと元の場所で見ます（`git blame` はそのまま使えます）。

## 開発

`apps/` の下で、それぞれ独立して動きます（`package.json` も `package-lock.json` も別々です）。2つで差のない部品は `packages/jd2-common/` に置き、両方から読み込みます。

```
cd apps/linkex-jd2        # または apps/gofile-jd2-manager
npm ci
npm test
```

- PR のたびに、CI（`.github/workflows/ci.yml`）が両方の拡張機能を確かめます。
- リリースは、版を上げてから `linkex-jd2-v2.11.0` や `gofile-jd2-manager-v0.13.0` のようなタグを push します。`.github/workflows/release.yml` が、ZIP を付けた「下書き」の Release を作ります。
- 開発用に `.output/chrome-mv3` などのフォルダを直接読み込んでいるときは注意してください。読み込むフォルダの場所が変わると、ブラウザは別の拡張機能として扱い、設定や記録が見えなくなります。
