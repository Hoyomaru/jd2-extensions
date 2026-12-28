// 単体テストの作り物の時計。テストの待ち（sleep・waitFor）は時計を進めるだけで、実際には待たない。
//
// setImmediate も作り物にする：fake-chrome の storage の読み書き（tick）も同じ時計で進み、待ちの間に順に終わる。
//
// 時計は、テストが進めていない間も、Node の処理が 1 周するたびに 1 ミリ秒ずつ進める。テストが直接 await した処理の中に
// 待ちがあっても止まらない。Vitest の shouldAdvanceTime は使わない：実際の時間に合わせて進むので、storage を 1 回読むたびに
// 本物のタイマーを待つことになり（Windows では 1 回で十数ミリ秒かかることがある）、テスト全体が 10 倍ほど遅くなる
import { afterAll, vi } from 'vitest';

// 作り物に替える前の、本物の setImmediate
const realImmediate = setImmediate;

export function useSteppedClock(): void {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date'],
  });
  let running = true;
  const step = () => {
    if (!running) return;
    vi.advanceTimersByTime(1);
    realImmediate(step);
  };
  realImmediate(step);
  afterAll(() => {
    running = false;
  });
}
