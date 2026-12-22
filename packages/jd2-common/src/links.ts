/** JD2 のダウンロード一覧（downloadsV2/queryLinks）で頼む項目。全件を取る（JD2 は絞り込めない） */
export const LINK_FIELDS = {
  bytesLoaded: true,
  bytesTotal: true,
  speed: true,
  finished: true,
  running: true,
  enabled: true,
  skipped: true,
  status: true,
  maxResults: -1,
  startAt: 0,
};

/** 消えるまでの間に受け取れたとみなす量の、速さからの見込みに掛けるゆとり */
const SPEED_SLACK = 2;

/**
 * JD2 の一覧から消えたリンクが、消える前に total（バイト）を受け取り終えていたと言えるか。
 * 最後に見た量で足りている、または最後に見た速さなら消えるまでに受け取れた、なら true。
 * total が分からないときの扱いは2つの拡張機能で違うので、呼ぶ側が先に決める
 */
export function receivedBeforeGone(
  /** 最後に見た様子。speed はバイト/秒。running は JD2 で動いていたか（無効・スキップ・止められていたら false） */
  seen: { bytes: number; speed: number; at: number; running: boolean },
  total: number,
  now: number,
): boolean {
  if (seen.bytes >= total) return true;
  if (!seen.running || seen.speed <= 0) return false;
  return seen.bytes + (seen.speed * Math.max(0, now - seen.at) * SPEED_SLACK) / 1000 >= total;
}
