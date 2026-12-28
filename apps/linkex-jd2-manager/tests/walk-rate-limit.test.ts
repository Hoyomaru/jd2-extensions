import assert from 'node:assert/strict';
import { afterAll, beforeAll, test, vi } from 'vitest';
import { linkexBridgeCancelWalk, linkexBridgeWalkShare } from '../src/background/linkex-bridge.ts';

// 待ちは1秒ずつなので、本物の時計だと止めるたびに1秒かかる。作り物の時計で進める
beforeAll(() => {
  vi.useFakeTimers();
});
afterAll(() => {
  vi.useRealTimers();
});

/** 429 と Retry-After を返されたとき、次の通信まで何ミリ秒待つことにしたか */
async function waitAfter429(retryAfter: string): Promise<number> {
  const g = globalThis as any;
  g.window = g;
  delete g.__linkexJd2WalkProgress;
  delete g.__linkexJd2WalkCancel;
  delete g.__linkexJd2Rate;
  g.__linkexJd2WalkClient = {
    get: async () => {
      throw { response: { status: 429, headers: { 'retry-after': retryAfter } } };
    },
  };
  const before = Date.now();
  const run = linkexBridgeWalkShare('t', 1);
  await vi.advanceTimersByTimeAsync(20);
  const waitMs = g.__linkexJd2Rate.blockedUntil - before;
  linkexBridgeCancelWalk('t');
  await vi.advanceTimersByTimeAsync(1_000);
  await run;
  return waitMs;
}

test('共有の読み取りは、Retry-After の秒数に合わせて待つ（15秒〜60秒）', async () => {
  for (const [value, expected] of [
    ['5', 15_000],
    ['20', 20_000],
    ['32', 32_000],
    ['50', 50_000],
    ['300', 60_000],
  ] as const) {
    const ms = await waitAfter429(value);
    assert.ok(ms >= expected && ms < expected + 1_000, `Retry-After ${value}: ${ms}ms`);
  }
});
