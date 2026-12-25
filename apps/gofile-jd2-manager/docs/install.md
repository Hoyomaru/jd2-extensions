# 入れ方・更新

## 必要なもの

- Chrome / Edge / Brave など Chromium 系のブラウザ（120 以降）
- JD2 へ送るなら [JDownloader 2](https://jdownloader.org/)。Click'n'Load は初期設定で有効です

> [!NOTE]
> gofile-jd2（ユーザースクリプト）を使っていた場合は、この拡張機能（v0.11.0 以降）を入れたら Tampermonkey / Violentmonkey から gofile-jd2 を削除してください。両方が入っている間は、gofile-jd2 の最後の版（v0.13.1）がツールバーを出さずに、削除するよう知らせます。gofile-jd2 の送信履歴・未送信・設定は引き継がれません（設定は、この拡張機能の設定の画面で入れ直してください）。

## インストール

Chrome ウェブストアには公開していないので、手動で読み込みます。

1. [Releases](https://github.com/Hoyomaru/jd2-extensions/releases?q=gofile-jd2-manager&expanded=true) から `gofile-jd2-manager-v<バージョン>.zip` をダウンロードして展開する
2. Chrome で `chrome://extensions` を開く
3. 右上の「デベロッパー モード」をオンにする
4. 「パッケージ化されていない拡張機能を読み込む」で、展開したフォルダ（`manifest.json` が入っているフォルダ）を選ぶ

展開したフォルダは削除・移動しないでください（拡張機能はそのフォルダから読み込まれます）。

## 更新

1. 新しいバージョンの ZIP を展開する
2. 前のフォルダの中身を消して、展開したファイル（`manifest.json` など）を入れる。フォルダそのものは消したり移したりしない
3. `chrome://extensions` でこの拡張機能の再読み込み（↻）を押す
4. 開いている Gofile のタブを読み込み直す

同じフォルダから読み込む限り、設定と履歴はそのまま引き継がれます（フォルダを移すと Chrome は別の拡張機能として扱い、記録が空になります。移す時は、先に設定の画面の「書き出す」でダウンロード済みの記録を保存してください）。新しいバージョンの通知を受け取るには、リポジトリの「Watch → Custom → Releases」を設定してください。

> v0.11.0 までは「Gofile Tab Cleaner」（リポジトリ名 gofile-tab-cleaner）という名前でした。v0.12.0 で名前と内部の名前（済みの記録を書き出したファイルの形など）を変えています。v0.11.0 以前で書き出した済みの記録のファイルは読み込めません。
