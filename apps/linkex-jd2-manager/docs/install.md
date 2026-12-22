# 入れ方・更新

## 必要なもの

- Microsoft Edge 120 以降（Chromium版。Chromeでもおそらく動きますが未確認です）
- [JDownloader 2](https://jdownloader.org/)。「設定 → 詳細設定」で `RemoteAPI: Deprecated Api Enabled` をオンにして再起動しておきます（この拡張機能は 127.0.0.1:3128 のローカルAPIで追加・完了確認・速度表示をします。このAPIはこのPCの中からしか使えず、パスワードはありません）
- Linkexのアカウント（共有ファイルは自分のストレージに保存しないと落とせないため、ログインが必要です）
- ビルドする場合は Node.js 22.18 以上（Vite と Vitest が必要とする版です。`package.json` の `engines` にも書いてあります）

## インストール

### ビルド済みのものを使う（かんたん）

1. [Releases](https://github.com/Hoyomaru/jd2-extensions/releases?q=linkex-jd2-manager&expanded=true) から `linkex-jd2-manager-vX.Y.Z.zip` をダウンロードし、好きな場所に展開します（このフォルダは消さずに置いておきます）
2. `edge://extensions` を開き、左下の「開発者モード」をオンにします
3. 「展開して読み込み」で、展開したフォルダ（`manifest.json` が入っているフォルダ）を選びます

### 自分でビルドする

```
npm install
npm run build
```

`.output/chrome-mv3/` に拡張機能ができるので、上の「ビルド済みのものを使う」の手順3でそのフォルダを選びます。

## 更新

フォルダの中身を新しい版に入れ替えてから、拡張機能の一覧で「再読み込み」を押します。キューや設定は残ります。

> v1 までは「Linkex Motrix」として、Motrix（aria2 RPC）へ渡していました。v2 で JD2 専用に変えています。Motrix に渡し済みだった件は、更新したときに「完了（Motrix版で渡した分）」として扱います（Motrix の中では最後まで続きます）。
