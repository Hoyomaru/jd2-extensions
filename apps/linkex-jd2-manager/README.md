# Linkex JD2 Manager

<img src="public/icons/icon-128.png" alt="" width="96" height="96" align="right" />

An unofficial Edge extension that downloads Linkex shares through JDownloader 2.

[Linkex](https://www.linkex.io/) の共有ファイルを、[JDownloader 2](https://jdownloader.org/)（JD2）でまとめて落とす Edge 拡張機能です。共有リンクを登録しておけば、ダウンロード URL を発行して JD2 に渡し、完了まで見届けます。

![Linkex JD2 Manager の専用ページ。共有ごとのファイルが並び、進み具合・速度・残り時間・転送量の残りが出る（ファイルもアカウントもすべて作り物）](docs/images/dashboard-2.18.png)

## 何ができるか

- **[キュー](docs/usage.md)**：共有リンクを貼る・右クリックする・共有ページのパネルから選ぶ、のどれでも追加でき、同じ中身のファイルは省く
- **[見届け](docs/how-it-works.md)**：JD2 での完了まで確かめ、途中で切れたものは新しい URL で取り直す
- **[見張り](docs/watch.md)**：あとからファイルが足される共有を読み直し、新着だけを拾う
- **[アカウントの切り替え](docs/accounts.md)**：転送量が尽きたら、Web 版に覚えさせた別のアカウントで続ける
- **[タブの整理](docs/usage.md#共有ページのタブを整理する)**：同じ共有のタブが複数あれば、最初に開いたタブだけを残す
- **[拡張子の直し](docs/fix-extensions.md)**：拡張子の無いファイルを中身から見分けて直す

## 最初に読むこと

> [!IMPORTANT]
> これは Linkex（LINKINFLU PTE. LTD.）の公式ツールではなく、関係もありません。個人利用の範囲で、Linkex の利用規約を守って使ってください。Linkex 側の仕様が変わると動かなくなることがあります。利用は自己責任でお願いします。

- 設定「残ったファイルを片付ける」をオンにすると、**Linkex の自分のストレージに元からあったファイルも消えます**。初期値はオフです（[設定](docs/settings.md)）
- 動作を確かめているのは Edge だけです

## ダウンロード

**[Releases から `linkex-jd2-manager-vX.Y.Z.zip` をダウンロード](https://github.com/Hoyomaru/jd2-extensions/releases?q=linkex-jd2-manager&expanded=true)**

変わったことは [CHANGELOG.md](CHANGELOG.md) にあります。

必要なもの：Edge、JDownloader 2、Linkex のアカウント（[くわしく](docs/install.md#必要なもの)）。

## はじめての 5 分

1. JD2 の「設定 → 詳細設定」で `RemoteAPI: Deprecated Api Enabled` をオンにして、JD2 を再起動します
2. ZIP を好きな場所に展開します。このフォルダは消さずに置いておきます
3. `edge://extensions` で「開発者モード」をオンにし、「展開して読み込み」で展開したフォルダを選びます
4. Linkex にログインしておきます
5. ツールバーのアイコン →「専用ページを開く」→「設定」で保存先を入れ、「接続テスト」を押します（設定は、変えたらすぐ保存されます）
6. 「キュー」に共有 URL を貼って「キューに追加」を押すと、ダウンロードが始まります

> [!IMPORTANT]
> **更新するとき**は、同じフォルダの中身を新しい版に入れ替えます。1〜2分で自動で切り替わります（v2.15.1 以前から上げるときは、拡張機能の一覧で「再読み込み」を押します）。キューや設定は残ります（[更新](docs/install.md#更新)）。

## 使い方・困ったとき

- [使い方の目次（docs/）](docs/README.md)
- [困ったとき](docs/troubleshooting.md)

## 開発する人へ

[ビルドとテスト](docs/dev/development.md)・[しくみ](docs/dev/architecture.md)・[Linkex への依存点](docs/dev/dependencies.md)。PR と版の出し方は、リポジトリ全体の [CONTRIBUTING.md](../../CONTRIBUTING.md) にあります。

## ライセンス

[MIT](LICENSE)
