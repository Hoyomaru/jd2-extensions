# Linkex への依存点

Linkex の Web版の作りが変わると、拡張機能が動かなくなることがあります。頼っているものを1つずつ確かめる点検があります。

## 点検

```
node scripts/check-linkex.mjs
```

公開されているページと JS を読むだけで、ログインも API の呼び出しもしません。GitHub Actions の「Linkex の依存点」（`.github/workflows/linkex-check.yml`）が毎週月曜に同じものを動かし、✖ があれば失敗して GitHub から通知が来ます（終了コード 2 は「Linkex を読めず、点検できなかった」です）。Actions の画面から手動でも動かせます。60日間リポジトリに動きがないと GitHub が定期実行を止めるので、そのときは Actions の画面から再開します。

API のパスや保存場所の名前は、点検が「依存点の表」のソースから取り出します。新しい依存点を足したら、この表と `scripts/check-linkex.mjs` も直します。

## 依存点の表

| 依存しているもの | 使っている箇所 | 壊れた時の症状 |
|---|---|---|
| ドライブのページが `https://www.linkex.io/drive/` で開け、iframe に埋め込めること | `linkex-frame.ts`・`drive-frame.ts` | 固定タブでの処理に切り替わる。URL が変わると処理が始まらない |
| 入り口のスクリプトの名前（`src/content/linkex-client.ts` の `index-….js` を探す正規表現）と、そこから `get`・`post`・`instance` を持つ通信部品が export されていること。ドライブ・`linkex.io`・`l2e.click` は別々の JS なので、それぞれ見る | `src/content/linkex-client.ts` | `index_not_found`・`client_not_found` のエラー。何も処理できない |
| 通信部品の指定 `skipGlobalMessage`（エラー表示を止める）・`skipAuth`（今のアカウントのログイン情報を付けない） | `linkex-bridge.ts`・`account-ops.ts` | Linkex の画面にエラーが出る。ほかのアカウントの転送量が正しく読めない |
| API のパスと、送る項目・容量と転送量の項目の名前 | `linkex-endpoints.ts`・`account-ops.ts` | その呼び出しだけが失敗する |
| localStorage の `linkex_user_cache_v1` の形（`currentUid`・`users`・`credentials` など）と、ログイン情報の期限 | `linkex-bridge.ts`・`account-ops.ts`・`src/shared/accounts.ts` | アカウントの一覧・切り替え・切り替わったことの見分けが働かない |
| 切り替えをほかのタブに知らせる BroadcastChannel の名前と中身 | `linkex-bridge.ts` の `linkexSwitchAccount` | 開いている Linkex のタブが前のアカウントのままになる |
| ダウンロードURLの配信元のドメイン（`fastspeedcdn.com`・`getvideo.tools`）。点検では分からない | `wxt.config.ts` の `host_permissions`（`engine-steps.ts` の `withExtension` で使う） | 名前に拡張子が無いファイルに拡張子が付かず、拡張機能の「エラー」に CORS のエラーが出る（ダウンロードは進む） |
| 共有ページのパンくずのクラス | `share-folder.ts` の `readCrumbs` | フォルダ用のボタンが出ない |

この点検で分からないもの：API の応答の形（ファイルの一覧・ダウンロードURL など）、回数の上限、JD2 とのやり取り。これらは実際に1件追加して確かめます。
