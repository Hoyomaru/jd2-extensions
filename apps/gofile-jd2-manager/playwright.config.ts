// E2E テストの設定。拡張機能を入れた Chromium の起動は tests/e2e/fixtures.mjs で行う
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  // 拡張機能の service worker は 1 つのブラウザに 1 つなので、テストごとにブラウザを分ける（tests/e2e/fixtures.mjs。
  // プロファイルも毎回新しい）。ブラウザどうしは何も共有しないので、手元では 4 つ同時に流す（約 33 秒 → 約 11 秒）。
  // popup.spec.mjs だけは、1 つのブラウザを使い回して順番に動かす。
  // CI は 3 つ（ランナーは 4 コア。2 つで約 32 秒、3 つで約 25 秒、4 つで約 22 秒。待ち行列の間隔を測るテストが
  // 遅れないよう、1 コア分を空けておく）
  workers: process.env.CI ? 3 : 4,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
});
