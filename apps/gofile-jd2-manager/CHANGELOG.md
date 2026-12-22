# 変わったこと

Gofile JD2 Manager の版ごとの変わったことです。形は [Keep a Changelog](https://keepachangelog.com/ja/1.1.0/) に合わせています。

Release の説明は、ここのその版の欄から作ります。出す前の変更は「未リリース」に書きます。v0.12.0 までの変わったことは、[元のリポジトリの Releases](https://github.com/Hoyomaru/gofile-jd2-manager/releases) にあります。

## [未リリース]

### 変更

- 自己診断の案内を、新しい文書の場所（`docs/dev/dependencies.md`）に合わせました
- 「送れたらタブを閉じる」で閉じたタブも「最近閉じたタブ」に「送信」の印つきで残し、開き直せるようにしました

### 修正

- 「送れたらタブを閉じる」で、JD2 の応答を待つ間に別のページへ移動したタブや、ピン留めしたタブまで閉じることがあったのを直しました
- 待ち行列で、タブを開けなかった URL が、開かないまま待ち行列と履歴から消えていたのを直しました。残しておき、1 分以内にもう一度試します

## [0.12.1] - 2026-12-22

- 必要な権限は v0.12.0 と同じです
- 更新したら、開いている Gofile のタブも読み込み直してください

### 修正

- Gofile のページで入れたパスワードを、Gofile のページ側に平文で渡さないようにしました（渡すのは有無だけです）。パスワード付きのフォルダを JD2 へ送る使い方は、これまでと同じです
- 履歴の消去など、ポップアップと設定の画面だけで使う操作は、ほかの場所から頼まれても受け付けないようにしました

[未リリース]: https://github.com/Hoyomaru/jd2-extensions/compare/gofile-jd2-manager-v0.12.1...main
[0.12.1]: https://github.com/Hoyomaru/jd2-extensions/releases/tag/gofile-jd2-manager-v0.12.1
