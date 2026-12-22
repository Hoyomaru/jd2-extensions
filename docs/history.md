# 元のリポジトリとの関係

- もとは [Hoyomaru/linkex-jd2](https://github.com/Hoyomaru/linkex-jd2) と [Hoyomaru/gofile-jd2-manager](https://github.com/Hoyomaru/gofile-jd2-manager) でした。履歴ごと `apps/` の下に移しています。
- 配布もこのリポジトリの [Releases](https://github.com/Hoyomaru/jd2-extensions/releases) に移しました。2つの拡張機能の版が同じ一覧に並ぶので、[README](../README.md#ダウンロード) の表のリンクから開いてください。これまでの版は、元のリポジトリの Releases に残しています。
- 移す前のコミットの説明にある `#27` のような番号は、元のリポジトリの PR の番号です（このリポジトリの番号ではありません）。
- 元のタグ `v2.10.0` は、ここでは `linkex-jd2-v2.10.0` のように、頭に拡張機能の名前を付けています。
- 移す前のファイルの履歴は、合流のコミットをまたぐので `git log -- apps/linkex-jd2/…` では途切れます。`git log linkex-jd2-v2.10.0 -- src/…` のように、元のタグと元の場所で見ます（`git blame` はそのまま使えます）。
