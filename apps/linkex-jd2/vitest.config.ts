import { defineConfig } from 'vitest/config';

// 単体テストと結合テスト（tests/**/*.test.ts）。E2E（tests/e2e/）は Playwright で別に流す。
// 結合テストは、偽の chrome（tests/support/fake-chrome.ts）を globalThis.chrome に置いて動かす
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // 本物の時計で数秒待つテスト（walk-rate-limit）と、遅い CI のため
    testTimeout: 30_000,
  },
});
