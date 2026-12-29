# Gofile への依存点

## 点検

「JD2 へ送る」ツールバーは Gofile の内部の仕組みを使っているので、Gofile の更新で壊れることがあります。「依存点の表」のものが今の Gofile にもあるかを、gofile.io の公開 JS・CSS を読んで確かめます（GET だけで、書き込みはしません）。✖ があれば終了コード 1 です。

```sh
node scripts/check-gofile.mjs
```

GitHub Actions の「GoFile の依存点」（`.github/workflows/gofile-check.yml`）が毎週月曜に同じものを動かし、✖ があれば失敗して GitHub から通知が来ます。Actions の画面から手動でも動かせます。60 日間リポジトリに動きがないと GitHub が定期実行を止めるので、そのときは Actions の画面から再開します。判定は `tests/check-gofile.test.mjs` で確かめています。

## 依存点の表

壊れた時は次の順に調べます。FileManager と Gofile の DOM を読む処理は `src/page/gofile-fm.ts` の `gofile` オブジェクトにまとめてあるので、まずそこを直します。新しい依存点を足したら、この表と `scripts/check-gofile.mjs` も直します。

| 依存しているもの | 使っている箇所 | 壊れた時の症状 |
|---|---|---|
| FileManager のコンストラクタが `this.loadSeq = 0` を代入すること（`Object.prototype.loadSeq` のセッターで捕まえる）。クラスフィールド構文（`loadSeq = 0;`）に変わるとセッターを通らない。捕まえ損ねた時は `popstate` を 1 回送って Gofile のルーターに今のページを描き直させ、作り直された FileManager を捕まえる（Gofile のルーターが `popstate` で同じ URL のページを作り直すことにも頼っている） | `gofile-fm.ts` の `installCapture()`・`gofile.recapture()` | 警告「ツールバーを表示できません（FileManager を捕捉できない）」。自己診断は「描き直させても捕捉できない」 |
| FileManager の `state`（`status === 'ready'`、`selection` が Set、`folder.children` / `contents`、`items`、`fileView`、`folder.code`）、`params.contentId`、`root`、`destroyed`。一覧の項目の `id` / `type` / `code` | `gofile` オブジェクト | `status` 自体が無いと警告が出る。値や名前が変わっただけだと、ツールバーが出ない・選択が数えられないなど、警告なしで動かなくなる |
| DOM の `#fm-root`（ファイル管理部分）と `#fm-toolbar`（ツールバーの挿入先） | `gofile.barState()` など | 警告「ツールバーを表示できません（#fm-toolbar が見つからない）」。`#fm-root` が変わると警告も出ない |
| 単一ファイルのページの URL が `/d/<コード>`（＋`#file=<ID>`）の形であること | `gofile.currentFileUrl()` | 「このファイル」でエラーのトースト |
| パスワード入力欄が `form[data-fm="password"]` の `password` 欄であること。Gofile がパスワードを覚える ID が `params.contentId` と `state.gate.contentId` であること。パスワード付きのフォルダの `folder.password` が `true` であること | `jd2-page.ts` のパスワードの記録、`gofile.passwordFormIds()` / `folderIds()` / `isProtected()` | 警告なしで、パスワードが JD2 に渡らなくなる（JD2 がパスワードを聞いてくる） |
| UI モジュール `/js/ui/menu.js`（`openMenu`）、`/js/ui/popup.js`（`popup.open`）、`/js/ui/toast.js`（`toast`） | `jd2-page.ts` の `start()` | 警告「起動できませんでした」。右クリックからの簡易版だけが動く |
| 上のモジュールの引数の形：`popup.open({ title, size, content, actions: [{ label, variant, onClick }] })`（`onClick` が `false` を返すと閉じない）、`toast(msg, { type })`、`openMenu({ anchor, placement, items })`（`type: 'label'` / `'separator'`）、メニューのアイコン名 `file` / `square-check-big` / `folder-tree` / `link` / `folder-cog` / `rotate-cw` / `history`。`popup.open` を重ねて開けることと、`onClick` に開いたポップアップの handle（`close()` を持つ）が渡ること | `runUrls` / `openChooser` / `sendChecked` / `buildBar` | 警告なしで、ポップアップやメニューの表示が崩れたり、ボタンが効かなくなったりする |
| メニューのアイコンが、Gofile が同梱している lucide（`/assets/vendor/lucide.min.js`）にあること | `buildBar` | 警告なしで、メニューのアイコンが空白になる |
| ページのタイトルが、読み込み中は `Files · Gofile`、中身が出たら `<フォルダ名> · Gofile`、不存在なら `Content not found · Gofile` であること（点検では確かめていない） | `src/utils/gofile.ts` の `isLoadingTitle()` / `isShownTitle()` / `isNotFoundTitle()` / `nameFromTitle()` | 不存在のタブが閉じなくなる。「今すぐ整理」が遅くなる。履歴にフォルダ名が出なくなる |
| Gofile の CSS のクラス（`input` / `panel` / `icon-btn` / `btn-secondary` と Tailwind のクラス）。Tailwind は Gofile 自身が使っているクラスしか CSS に入れないので、Gofile が使っていないクラスは効かない | ツールバー・ポップアップの HTML | 見た目だけが崩れる |

## JD2 の対応サイトへの依存点

Gofile のほかのサイトのページの中身は読みません。頼っているのは JD2 の側だけで、週 1 回の点検には入れていません。

| 依存しているもの | 壊れた時の症状 |
|---|---|
| JD2 のローカル API の `plugins/getAllPluginRegex` が、サイトの名前ごとに URL の形（Java の正規表現）を返すこと。ファイルを直接指す URL のプラグインの名前が `http links` であること | 設定の画面の「JD2 の対応サイトの一覧」が取れない。前に取った一覧（なければ Gofile と Bunkr だけ）で動き続ける |
| JD2 の一覧で、アルバムの中のファイルに、送ったアルバムの URL が付くこと。URL を書き直すサイトでは、中身の言葉が送った URL にも入っていること（`isShortened`） | 落とし終えても通知が来ず、10 分後に「確かめられなかった」になる |

2026-12-26 に、19 サイト（Bunkr・Pixeldrain・Cyberdrop・1fichier・MEGA・KrakenFiles・MediaFire・Rapidgator・Google ドライブ・Dropbox など）で、存在しない ID を本物の JD2 に送り、2 つ目を確かめました。

## 調べ方の目安

- まず右クリックの「JD2 へ送る」→「自己診断」を開き、✖ の行から上の表の該当する行を探す。手元で `node scripts/check-gofile.mjs` を動かしてもよい（CSS のクラスとアイコンはこちらでしか確かめられない）
- DevTools の Sources で `/js/ui/menu.js` などを開き、export の名前と引数を確かめる
- Gofile のスクリプトで `loadSeq` を検索し、FileManager のコンストラクタと `state` の中身を確かめる
- Console で `[JD2 Link Manager]` の出力を見る
