# JD2 Link Manager

<img src="src/public/icons/icon128.png" alt="" width="96" height="96" align="right" />

An unofficial Chrome extension that sends links from any site JDownloader 2 supports to it with one click, and tidies up Gofile tabs.

[JDownloader 2](https://jdownloader.org/)（JD2）が対応しているサイトのページやリンクを、1 回押すだけで JD2 へ送る Chrome 拡張機能です。Gofile では、専用のツールバーと、タブ（`https://gofile.io/d/<contentId>`）の整理も使えます。v0.17.0 までの名前は「Gofile JD2 Manager」です。

<img src="docs/images/popup-0.19.png" alt="JD2 Link Manager のポップアップ。今見ているページの名前と「JD2 へ送る」ボタン、JD2 で落とし終えるのを待っている数と、最近閉じたタブが、閉じた理由（済み・不存在・重複）と一緒に並ぶ（中身はすべて作り物）" width="380">

## 何ができるか

- **[JD2 へ送る](docs/send-to-jd2.md)**：Gofile のページのツールバーから、表示中のフォルダ・選択した項目・貼った URL を Click'n'Load で JD2 へ渡す。ほかのページのリンクも、右クリックやポップアップからそのまま送れる
- **[対応サイトのページからワンクリックで送る](docs/send-to-jd2.md#対応サイトのリンクを送る)**：Bunkr・Pixeldrain・MEGA など、JD2 が対応しているサイト（4,000 以上）のページの右下にボタンを出し、開いているアルバムやファイルを JD2 へ渡す
- **[JD2 の結果の見届け](docs/usage.md#jd2-の結果を見る)**：落とし終えた・失敗した・確かめられなかったを通知で知らせ、ポップアップから 1 件ずつ送り直せる
- **[不存在タブの自動クローズ](docs/detection.md#不存在)**：削除済み・存在しないコンテンツのタブを閉じる
- **[重複タブの整理](docs/detection.md#重複)**：同じコンテンツのタブが複数あれば、最初に開いたタブだけを残す
- **[Too many requests の自動再読み込み](docs/detection.md#too-many-requests)**：アクセス集中で開けなかったタブを、時間をおいて開き直す
- **[ダウンロード済みタブの自動クローズ](docs/detection.md#ダウンロード済み)**：JD2 で落とし終えたコンテンツを、また開いたら閉じる
- **[URL をまとめて開く](docs/usage.md#url-をまとめて開く)**：貼り付けた一覧や、右クリックしたページの Gofile リンクを、間隔をあけて少しずつ開く

## 最初に読むこと

> [!IMPORTANT]
> 非公式のツールです。JDownloader・Gofile（WOJTEK SAS）や、ほかの対応サイトとは関係ありません。サイトの作りが変わると、動かなくなることがあります。

- 条件に合うタブを**自動で閉じます**。ピン留めしたタブは閉じません（[安全のための決まり](docs/detection.md#安全のための決まり)）。自動処理は、ポップアップのスイッチで 1 つずつオフにできます
- Gofile と、ボタンを出すと許可したサイトのほかは、タブの URL やタイトルは見えません（[必要な権限](docs/permissions.md)）

## ダウンロード

**[Releases から `gofile-jd2-manager-vX.Y.Z.zip` をダウンロード](https://github.com/Hoyomaru/jd2-extensions/releases?q=gofile-jd2-manager&expanded=true)**

変わったことは [CHANGELOG.md](CHANGELOG.md) にあります。Chrome ウェブストアには公開していません。

必要なもの：Chrome / Edge / Brave など Chromium 系のブラウザ（120 以降）。JD2 へ送るなら JDownloader 2（[くわしく](docs/install.md#必要なもの)）。

## はじめての 5 分

1. ZIP を好きな場所に展開します。このフォルダは消したり移したりしないでください
2. `chrome://extensions` で「デベロッパー モード」をオンにし、「パッケージ化されていない拡張機能を読み込む」で展開したフォルダを選びます
3. JD2 を起動しておきます
4. Gofile のフォルダを開き、ツールバーの「JD2 へ送る」→「このフォルダ全体」を押します
5. 初めて送ったときだけ、JD2 に確認が出るので「許可」を押します

> [!IMPORTANT]
> **更新するとき**は、同じフォルダの中身を新しい版に入れ替えます。5 分ほどで自動で切り替わります（v0.15.0 以前から上げる時は、拡張機能の一覧で再読み込み（↻）を押します）。フォルダを移すと、設定と記録が引き継がれません（[更新](docs/install.md#更新)）。

## 使い方・困ったとき

- [使い方の目次（docs/）](docs/README.md)
- [困ったとき](docs/troubleshooting.md)

## 開発する人へ

[ビルドとテスト](docs/dev/development.md)・[しくみ](docs/dev/architecture.md)・[Gofile への依存点](docs/dev/dependencies.md)。PR と版の出し方は、リポジトリ全体の [CONTRIBUTING.md](../../CONTRIBUTING.md) にあります。

## ライセンス

[MIT](LICENSE)
