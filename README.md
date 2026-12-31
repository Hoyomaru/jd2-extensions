![jd2-extensions — ブラウザから、JDownloader 2 へ。](docs/images/banner.png)

# jd2-extensions

Two unofficial browser extensions that hand downloads over to JDownloader 2: one for Linkex, one for Gofile and every other site JDownloader 2 supports.

[JDownloader 2](https://jdownloader.org/)（JD2）と一緒に使う、個人用のブラウザ拡張機能を 2 つ置いています。2 つは別々の拡張機能で、片方だけでも使えます。

![Linkex JD2 Manager の専用ページ。共有ごとのファイルが並び、進み具合・速度・残り時間・転送量の残りが出る（ファイルもアカウントもすべて作り物）](apps/linkex-jd2-manager/docs/images/dashboard-2.18.png)

## 何ができるか

- **[Linkex JD2 Manager](apps/linkex-jd2-manager/README.md)**（Edge）：Linkex の共有リンクを登録しておくと、中のファイルを JD2 に渡し、ダウンロードが終わるまで見届ける
- **[JD2 Link Manager](apps/gofile-jd2-manager/README.md)**（Chrome・Edge など）：JD2 が対応しているサイト（Gofile・Bunkr など 4,000 以上）のページやリンクを、ワンクリックで JD2 へ送る。Gofile では、消えたページや重複したタブも片付ける

iPhone などの共有ボタンから PC に送りたいときや、iPhone で JD2 の様子を見て動かしたいときは、[リンクの受け口](tools/link-inbox/README.md) も使えます（任意）。

前からPCにあるファイルを Linkex の共有から省きたいときは、[手元にあるファイルの記録作り](tools/linkex-owned/README.md) を使えます（任意）。

## 最初に読むこと

> [!IMPORTANT]
> どちらも非公式のツールです。JDownloader や、Linkex・Gofile などのサイトとは関係ありません。それぞれの利用規約を守り、自己責任で使ってください。サイトの作りが変わると、動かなくなることがあります。

- 個人用に作ったものです。不具合の報告は歓迎しますが、対応できるとは限りません
- JD2 Link Manager は、条件に合う Gofile のタブを**自動で閉じます**（[判定のしくみと、閉じないための決まり](apps/gofile-jd2-manager/docs/detection.md)）
- Linkex JD2 Manager の設定「残ったファイルを片付ける」をオンにすると、**Linkex の自分のストレージに元からあったファイルも消えます**。初期値はオフです（[設定](apps/linkex-jd2-manager/docs/settings.md)）

## ダウンロード

| 拡張機能 | ダウンロード | 変わったこと |
| --- | --- | --- |
| Linkex JD2 Manager | [Releases（linkex-jd2-manager）](https://github.com/Hoyomaru/jd2-extensions/releases?q=linkex-jd2-manager&expanded=true) | [CHANGELOG](apps/linkex-jd2-manager/CHANGELOG.md) |
| JD2 Link Manager | [Releases（gofile-jd2-manager）](https://github.com/Hoyomaru/jd2-extensions/releases?q=gofile-jd2-manager&expanded=true) | [CHANGELOG](apps/gofile-jd2-manager/CHANGELOG.md) |

> [!NOTE]
> 2 つの版が同じ一覧に並ぶので、「Latest」の印ではなく、上の表のリンクから開いてください。GitHub の「Code」→「Download ZIP」は、そのままでは拡張機能として読み込めません。

## 使い方・困ったとき

| | Linkex JD2 Manager | JD2 Link Manager |
| --- | --- | --- |
| 入れ方・更新 | [install.md](apps/linkex-jd2-manager/docs/install.md) | [install.md](apps/gofile-jd2-manager/docs/install.md) |
| 使い方の目次 | [docs/](apps/linkex-jd2-manager/docs/README.md) | [docs/](apps/gofile-jd2-manager/docs/README.md) |
| 困ったとき | [troubleshooting.md](apps/linkex-jd2-manager/docs/troubleshooting.md) | [troubleshooting.md](apps/gofile-jd2-manager/docs/troubleshooting.md) |

不具合は [Issues](https://github.com/Hoyomaru/jd2-extensions/issues/new/choose) から知らせてください。安全にかかわるものは、[SECURITY.md](.github/SECURITY.md) の方法でお願いします。

## 開発する人へ

フォルダの分け方・確かめるコマンド・版の出し方は [CONTRIBUTING.md](CONTRIBUTING.md) に、元の 2 つのリポジトリとの関係は [docs/history.md](docs/history.md) にあります。

## ライセンス

[MIT](LICENSE)
