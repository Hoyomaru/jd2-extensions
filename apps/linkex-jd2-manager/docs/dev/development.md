# ビルドとテスト

コマンドは `apps/linkex-jd2-manager/` の中で動かします。

- `npm run build` は型チェック（`tsc --noEmit`）もしてから、[WXT](https://wxt.dev/) でビルドします。入り口（Service Worker・コンテンツスクリプト・画面の HTML）は `src/entrypoints/` に置き、処理は `src/background/`・`src/content/` などに置きます。`manifest.json` は `wxt.config.ts` と入り口のファイルから作り、版は `package.json` から取ります
- WXT はビルド中に入り口のファイルを読み込みます。`chrome` や画面に触る処理は、読み込んだだけでは動かないよう、入り口から呼ぶ関数（`startBackground` など）の中に書きます
- `node scripts/check-manifest.mjs` は、ビルドした `manifest.json` の権限・スクリプトを入れるページ・版を確かめます（CI でも動きます）。変えるときはこのスクリプトも直します
- 型チェックだけなら `npm run typecheck`（テストのコードも `tsconfig.test.json` で型チェックします）、テストは `npm test`
- lint と書式は [Biome](https://biomejs.dev/) で見ます。`npm run lint` で lint、`npm run format` で書式をそろえ、`npm run check` で両方を確かめます（直しはしません）。設定は `biome.json`（`any` と `!` は、Linkex の応答の形や strict の型チェックとの兼ね合いで使っているので見ません。CSS は lint だけで、書式は見ません）
- GitHub に push すると、Actions（`.github/workflows/ci.yml`）が lint・書式・型チェック・テスト・ビルドを回します。`linkex-jd2-manager-v2.12.0` のようなタグを push すると、ビルドした拡張機能を `linkex-jd2-manager-v2.12.0.zip` にして「下書き」の Release に付けます（タグと `package.json` の版がそろっていないと止まります）。手元で作るなら `npm run zip`（`.output/` にできます）
- テストは Vitest で動かします（`vitest.config.ts`）。確かめる文は `node:assert/strict` です。1つのファイルだけなら `npx vitest run tests/queue-add.test.ts` のように書きます
- 結合テスト（`tests/integration/`）は、本物の Service Worker のコードを、偽の chrome・Linkex・JD2（`tests/support/`）と作り物の時計で動かします。アカウントの切り替え・渡している最中の停止・途中での片付け（`resetAt`）・速度制限（429）・Service Worker の再起動を確かめます。background が使う chrome の API を増やしたら、`tests/support/fake-chrome.ts` にも足します
- E2E（`tests/e2e/`、`npm run e2e`）は、ビルドした拡張機能を Playwright の Chromium に入れ、偽の Linkex（127.0.0.1 の https）と偽の JD2（http）で、共有の追加から完了まで（埋め込みが使えず固定タブで進むときも）と、アカウントの切り替えを通します。初めてのときは `npx playwright install chromium` が要ります。Actions の `e2e` でも動きます
- キューの件数が多いときの保存と通知の時間は `node scripts/measure-queue.mjs`（ビルドの後）で測れます。結果は [queue-size.md](queue-size.md) にあります
- 普段使う分は、開発フォルダからではなく、[Releases の ZIP を展開した別のフォルダ](../install.md)から読み込んでください。`.output/chrome-mv3` は `npm run build` や `npm run e2e` のたびに中身が変わるので、普段使う分まで作りかけの版になってしまいます
- ビルドし直したら、拡張機能の一覧で「再読み込み」を押し、開いている共有ページも再読み込みします。`npm run dev` にすると、開発用のブラウザが別に開き、ソースを変えるたびに自動で読み直されます（出力は `.output/chrome-mv3-dev/`。普段のブラウザの設定や記録は使いません）
