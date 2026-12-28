// E2E テストの設定。拡張機能を入れた Chromium の起動は tests/e2e/fixtures.mjs で行う
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // CI は 3 つ（ランナーは 4 コア。2 つで約 32 秒、3 つで約 24 秒）
  workers: process.env.CI ? 3 : 2,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
});
