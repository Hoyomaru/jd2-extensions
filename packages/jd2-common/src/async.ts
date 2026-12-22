/** 指定した時間だけ待つ */
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 頼まれた順に1本ずつ実行する関数を作る（前の処理が失敗しても、次の処理は動かす）。
 * storage の「読んでから書く」を同時に走らせると、片方の書き込みが消えるので、それを防ぐのに使う。
 * 失敗は呼んだ側にそのまま返す。onError を渡すと、それとは別に知らせる（記録用）
 */
export function createSerial(onError?: (e: unknown) => void): <T>(fn: () => T | Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => T | Promise<T>): Promise<T> => {
    const next = tail.then(fn, fn);
    tail = next.catch((e: unknown) => onError?.(e));
    return next;
  };
}
