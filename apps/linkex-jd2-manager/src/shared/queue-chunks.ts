import { newRev, type Rev, revFrom } from './glance.ts';
import { QUEUE_KEY, type QueueItem } from './queue.ts';

/**
 * キューの保存の形。CHUNK_SIZE 件ずつのかたまりに分けて、別々のキーに置く。
 * 1つのキーにまとめると、1件変えるたびに全体を書き直し、開いている画面にも全体が届くため。
 *
 * - `queueChunks`：かたまりの数。これより後ろのかたまりは、消し残しなので読まない
 * - `queue:0`・`queue:1`…：キューの並びのまま、前から CHUNK_SIZE 件ずつ
 * - `queueRev`：キューを書くたびに変わる印。前に作った要約が、今のキューのものかを見分ける（glance.ts）
 *
 * chrome.storage の set は、1回で渡したキーをまとめて書く（一部だけ書かれることはない）。
 * だから、かたまりの数・中身・印は必ず1回の set で書く（writeChunks）。
 * v2.10.1 までは `queue` の1つのキーに全体を置いていた。それが残っていれば、そちらを正しいものとして読む
 */
export const QUEUE_CHUNKS_KEY = 'queueChunks';
export const QUEUE_REV_KEY = 'queueRev';
export const CHUNK_SIZE = 200;
const CHUNK_PREFIX = 'queue:';
const chunkKey = (index: number) => `${CHUNK_PREFIX}${index}`;

type Changes = Record<string, { newValue?: unknown }>;

/** 中身が同じか（JSON で表せる値だけを比べる。値が undefined の項目は、保存すると消えるので無いのと同じ） */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const key in x) if (!sameValue(x[key], y[key])) return false;
  for (const key in y) if (y[key] !== undefined && x[key] === undefined) return false;
  return true;
}

/**
 * before を after に変えるために、書くキーと消すキー。中身が変わったかたまりだけを書く。
 * before が null なら、全部を書く（古い形からの移し替え）
 */
export function queueWrites(
  before: readonly QueueItem[] | null,
  after: readonly QueueItem[],
  size = CHUNK_SIZE,
): { set: Record<string, unknown>; remove: string[] } {
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  const countBefore = Math.ceil((before?.length ?? 0) / size);
  const count = Math.ceil(after.length / size);
  for (let i = 0; i < count; i++) {
    const chunk = after.slice(i * size, (i + 1) * size);
    if (!before || !sameValue(before.slice(i * size, (i + 1) * size), chunk)) set[chunkKey(i)] = chunk;
  }
  if (!before || count !== countBefore) set[QUEUE_CHUNKS_KEY] = count;
  for (let i = count; i < countBefore; i++) remove.push(chunkKey(i));
  return { set, remove };
}

/** queueWrites で決めたかたまりを、新しい印と一緒に書く。書いた印を返す */
export async function writeChunks(set: Record<string, unknown>): Promise<Rev> {
  const rev = newRev();
  await chrome.storage.local.set({ ...set, [QUEUE_REV_KEY]: rev });
  return rev;
}

/** キューが変わった知らせか */
export function isQueueChange(changes: Changes): boolean {
  return Object.keys(changes).some((k) => k === QUEUE_KEY || k === QUEUE_CHUNKS_KEY || k.startsWith(CHUNK_PREFIX));
}

/** 保存されているキューを、かたまりのまま読む。legacy は、古い形（1つのキー）で残っていたか */
async function readChunks(): Promise<{ chunks: QueueItem[][]; legacy: boolean; rev: Rev }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const head = await chrome.storage.local.get([QUEUE_KEY, QUEUE_CHUNKS_KEY, QUEUE_REV_KEY]);
    const rev = revFrom(head[QUEUE_REV_KEY]);
    if (Array.isArray(head[QUEUE_KEY])) return { chunks: [head[QUEUE_KEY] as QueueItem[]], legacy: true, rev };
    const count = (head[QUEUE_CHUNKS_KEY] as number | undefined) ?? 0;
    if (count === 0) return { chunks: [], legacy: false, rev };
    const keys = Array.from({ length: count }, (_, i) => chunkKey(i));
    const stored = await chrome.storage.local.get([QUEUE_CHUNKS_KEY, QUEUE_REV_KEY, ...keys]);
    // 数を読んでから中身を読むまでの間に、かたまりの数が変わっていたら読み直す
    if (stored[QUEUE_CHUNKS_KEY] === count && keys.every((k) => Array.isArray(stored[k]))) {
      return { chunks: keys.map((k) => stored[k] as QueueItem[]), legacy: false, rev: revFrom(stored[QUEUE_REV_KEY]) };
    }
  }
  throw new Error('保存したキューを読めませんでした');
}

/** 保存されているキューと、その印を読む */
export async function readStoredQueue(): Promise<{ items: QueueItem[]; legacy: boolean; rev: Rev }> {
  const { chunks, legacy, rev } = await readChunks();
  return { items: chunks.flat(), legacy, rev };
}

/**
 * 古い形（1つのキー）で残っていたキューを、分けた形に移す。
 * 分けた形で書けてから古いキーを消すので、途中で止まっても中身は残る（次に起きたときに移し直す）。書いた印を返す
 */
export async function migrateQueue(items: readonly QueueItem[]): Promise<Rev> {
  // 前の版に戻して使った後だと、その前に分けて書いたかたまりが残っている。使わない分は一緒に消す
  const stored = await chrome.storage.local.get([QUEUE_CHUNKS_KEY]);
  const countBefore = (stored[QUEUE_CHUNKS_KEY] as number | undefined) ?? 0;
  const { set } = queueWrites(null, items);
  const rev = await writeChunks(set);
  const unused = Array.from({ length: countBefore }, (_, i) => chunkKey(i)).filter((k) => !(k in set));
  await chrome.storage.local.remove([QUEUE_KEY, ...unused]);
  return rev;
}

/**
 * 画面でキューを受け取る。初めに今の中身を、その後は変わるたびに全体を渡す（届くのは変わったかたまりだけで、
 * 残りは手元に持っているものとつなぐ）。返した関数を呼ぶと、受け取りをやめる。
 * pick を渡すと、その結果だけを手元に持つ（null なら持たない）。共有ページのパネルのように、いくつも開く画面で使う
 * （何万件ものキューを、開いているタブの数だけ丸ごと持たないため）
 */
export function watchQueue(onItems: (items: QueueItem[]) => void): () => void;
export function watchQueue<T>(onItems: (items: T[]) => void, pick: (item: QueueItem) => T | null): () => void;
export function watchQueue<T>(onItems: (items: T[]) => void, pick?: (item: QueueItem) => T | null): () => void {
  const keep = (chunk: QueueItem[]): T[] => {
    if (!pick) return chunk as unknown as T[];
    const kept: T[] = [];
    for (const item of chunk) {
      const picked = pick(item);
      if (picked !== null) kept.push(picked);
    }
    return kept;
  };
  /** 手元に持っているかたまり。読み終わるまでは null */
  let chunks: T[][] | null = null;
  /** 読んでいる間に届いた変化。読んだ中身より新しいかもしれないので、読み終えてから順に当てる */
  let waiting: Changes[] = [];
  let stopped = false;

  const apply = (to: T[][], changes: Changes) => {
    for (const [key, change] of Object.entries(changes)) {
      if (key.startsWith(CHUNK_PREFIX) && change.newValue) {
        to[Number(key.slice(CHUNK_PREFIX.length))] = keep(change.newValue as QueueItem[]);
      }
    }
    const count = changes[QUEUE_CHUNKS_KEY]?.newValue as number | undefined;
    if (count !== undefined) to.length = count;
  };

  const load = async () => {
    chunks = null;
    waiting = [];
    const read = (await readChunks()).chunks.map(keep);
    if (stopped) return;
    // 読んでいる間に古い形からの移し替えが終わっていたら、読んだ中身の区切りが違うので読み直す
    if (waiting.some((c) => c[QUEUE_KEY])) return load();
    for (const changes of waiting) apply(read, changes);
    waiting = [];
    chunks = read;
    onItems(read.flat());
  };
  const start = () => void load().catch((e) => console.warn('キューを読めませんでした', e));

  const onChanged = (changes: Changes, area: string) => {
    if (area !== 'local' || !isQueueChange(changes)) return;
    if (!chunks) waiting.push(changes);
    else if (changes[QUEUE_KEY]) start();
    else {
      apply(chunks, changes);
      onItems(chunks.flat());
    }
  };
  chrome.storage.onChanged.addListener(onChanged);
  start();
  return () => {
    stopped = true;
    chrome.storage.onChanged.removeListener(onChanged);
  };
}
