import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'vitest';
import type { QueueItem } from '../src/shared/queue.ts';
import {
  CHUNK_SIZE,
  QUEUE_CHUNKS_KEY,
  QUEUE_REV_KEY,
  isQueueChange,
  migrateQueue,
  queueWrites,
  readStoredQueue,
  sameValue,
  watchQueue,
} from '../src/shared/queue-chunks.ts';

const item = (n: number, note = '') => ({ id: `t:${n}`, name: `${n}.mp4`, state: 'pending', note }) as unknown as QueueItem;
const items = (count: number) => Array.from({ length: count }, (_, i) => item(i));

/** 本物に合わせた storage：値は写して持ち、変わったキーだけを1回の知らせにまとめる。返事と知らせは遅れて届く */
function fakeStorage() {
  let data: Record<string, unknown> = {};
  let listeners: ((c: Record<string, { newValue?: unknown }>, area: string) => void)[] = [];
  /** 次の get の返事を作った直後に1回だけ動かす */
  let afterGet: (() => void) | null = null;
  const later = () => new Promise<void>((r) => setImmediate(r));
  const emit = (changes: Record<string, { newValue?: unknown }>) => {
    if (Object.keys(changes).length === 0) return;
    void later().then(() => {
      for (const fn of listeners) fn(changes, 'local');
    });
  };
  const api = {
    get: async (keys: string[]) => {
      const found = structuredClone(Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]])));
      const hook = afterGet;
      afterGet = null;
      hook?.();
      await later();
      return found;
    },
    set: async (values: Record<string, unknown>) => {
      const changes: Record<string, { newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(values)) {
        const text = JSON.stringify(v);
        if (JSON.stringify(data[k]) === text) continue;
        data[k] = JSON.parse(text);
        changes[k] = { newValue: JSON.parse(text) };
      }
      emit(changes);
      await later();
    },
    remove: async (keys: string | string[]) => {
      const changes: Record<string, { newValue?: unknown }> = {};
      for (const k of [keys].flat()) {
        if (k in data) changes[k] = {};
        delete data[k];
      }
      emit(changes);
      await later();
    },
  };
  return {
    chrome: {
      storage: {
        local: api,
        onChanged: {
          addListener: (fn: (typeof listeners)[number]) => listeners.push(fn),
          removeListener: (fn: (typeof listeners)[number]) => {
            listeners = listeners.filter((l) => l !== fn);
          },
        },
      },
    },
    api,
    keys: () => Object.keys(data).sort(),
    reset: (next: Record<string, unknown>) => {
      data = structuredClone(next);
    },
    onNextGet: (fn: () => void) => {
      afterGet = fn;
    },
    listenerCount: () => listeners.length,
  };
}

let storage = fakeStorage();
const realChrome = (globalThis as any).chrome;
beforeEach(() => {
  storage = fakeStorage();
  (globalThis as any).chrome = storage.chrome;
});
afterEach(() => {
  (globalThis as any).chrome = realChrome;
});

const settled = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
};
/** Service Worker の保存と同じ順で書く */
async function save(before: QueueItem[] | null, after: QueueItem[]) {
  const { set, remove } = queueWrites(before, after);
  if (Object.keys(set).length > 0) await storage.api.set(set);
  if (remove.length > 0) await storage.api.remove(remove);
}

test('1件だけ変えたら、その件が入っているかたまりだけを書く', () => {
  const before = items(1_000);
  const after = structuredClone(before);
  after[450].note = '変えた';
  const { set, remove } = queueWrites(before, after);
  assert.deepEqual(Object.keys(set), ['queue:2']);
  assert.deepEqual(set['queue:2'], after.slice(400, 600));
  assert.deepEqual(remove, []);
});

test('何も変わらなければ、何も書かない', () => {
  assert.deepEqual(queueWrites(items(500), items(500)), { set: {}, remove: [] });
  assert.deepEqual(queueWrites([], []), { set: {}, remove: [] });
});

test('後ろに足したら、最後のかたまりから後ろと、かたまりの数を書く', () => {
  const { set } = queueWrites(items(CHUNK_SIZE + 1), items(CHUNK_SIZE * 2 + 1));
  assert.deepEqual(Object.keys(set).sort(), ['queue:1', 'queue:2', QUEUE_CHUNKS_KEY]);
  assert.equal(set[QUEUE_CHUNKS_KEY], 3);
});

test('減らしたら、余ったかたまりを消す。空にしたら数を0にする', () => {
  const less = queueWrites(items(CHUNK_SIZE * 3), items(CHUNK_SIZE));
  assert.deepEqual(less, { set: { [QUEUE_CHUNKS_KEY]: 1 }, remove: ['queue:1', 'queue:2'] });
  const none = queueWrites(items(5), []);
  assert.deepEqual(none, { set: { [QUEUE_CHUNKS_KEY]: 0 }, remove: ['queue:0'] });
});

test('sameValue：中の配列や印も比べ、値が undefined の項目は無いのと同じに扱う', () => {
  assert.ok(sameValue({ a: 1, b: undefined }, { a: 1 }));
  assert.ok(sameValue({ a: 1 }, { a: 1, b: undefined }));
  assert.ok(!sameValue({ a: 1 }, { a: 1, b: null }));
  assert.ok(!sameValue({ a: 1, b: 2 }, { a: 1 }));
  assert.ok(!sameValue({ ids: ['x'] }, { ids: ['x', 'y'] }));
  assert.ok(!sameValue({ h: { url: 'x' } }, { h: { url: 'y' } }));
  assert.ok(!sameValue([], {}));
});

test('isQueueChange：キューのキーだけに反応する', () => {
  assert.ok(isQueueChange({ 'queue:3': {} }));
  assert.ok(isQueueChange({ [QUEUE_CHUNKS_KEY]: {} }));
  assert.ok(isQueueChange({ queue: {} }));
  assert.ok(!isQueueChange({ engine: {}, events: {} }));
});

test('readStoredQueue：分けて書いたものを並びのまま読む。古い形が残っていれば、そちらを読む', async () => {
  assert.deepEqual(await readStoredQueue(), { items: [], legacy: false, rev: null });
  await save(null, items(450));
  assert.deepEqual(await readStoredQueue(), { items: items(450), legacy: false, rev: null });
  // 前の版に戻して使い、また新しい版にしたとき。前の版が書いたほうが新しい
  await storage.api.set({ queue: items(3) });
  assert.deepEqual(await readStoredQueue(), { items: items(3), legacy: true, rev: null });
});

test('migrateQueue：古いキーと、前に分けて書いた余りのかたまりを消す。書いた印を返す', async () => {
  await save(null, items(CHUNK_SIZE * 3));
  await storage.api.set({ queue: items(5) });
  const rev = await migrateQueue(items(5));
  assert.ok(rev);
  assert.deepEqual(storage.keys(), ['queue:0', QUEUE_CHUNKS_KEY, QUEUE_REV_KEY]);
  assert.deepEqual(await readStoredQueue(), { items: items(5), legacy: false, rev });
});

test('readStoredQueue：読んでいる間にかたまりの数が変わったら、読み直す', async () => {
  await save(null, items(CHUNK_SIZE * 3));
  storage.onNextGet(() => void save(items(CHUNK_SIZE * 3), items(10)));
  assert.deepEqual((await readStoredQueue()).items, items(10));
});

test('readStoredQueue：中身が欠けていたら、空のキューとして扱わずに失敗にする', async () => {
  storage.reset({ [QUEUE_CHUNKS_KEY]: 2, 'queue:0': items(CHUNK_SIZE) });
  await assert.rejects(readStoredQueue(), /読めませんでした/);
});

test('watchQueue：初めの中身と、その後の変化を全体で渡す。やめたら渡さない', async () => {
  const first = items(450);
  await save(null, first);
  await settled();
  const got: QueueItem[][] = [];
  const stop = watchQueue((all) => got.push(all));
  await settled();
  assert.deepEqual(got, [first]);

  const changed = structuredClone(first);
  changed[250].note = '変えた';
  await save(first, changed);
  await settled();
  assert.deepEqual(got.at(-1), changed);
  // 変わっていないかたまりの件は、手元のものをそのまま使う
  assert.equal(got.at(-1)![0], got[0][0]);

  await save(changed, changed.slice(0, 10));
  await settled();
  assert.deepEqual(got.at(-1), changed.slice(0, 10));
  await save(changed.slice(0, 10), []);
  await settled();
  assert.deepEqual(got.at(-1), []);

  const count = got.length;
  stop();
  assert.equal(storage.listenerCount(), 0);
  await save([], items(1));
  await settled();
  assert.equal(got.length, count);
});

test('watchQueue：読んでいる間に変わっても、最後は保存した中身と同じになる', async () => {
  const before = items(450);
  const after = structuredClone([...before, ...items(300)]);
  after[0].note = '変えた';
  await save(null, before);
  await settled();
  let last: QueueItem[] = [];
  storage.onNextGet(() => void save(before, after));
  const stop = watchQueue((all) => {
    last = all;
  });
  await settled();
  assert.deepEqual(last, after);
  stop();
});

test('watchQueue：古い形で開いている間に移し替えられても、中身が崩れない', async () => {
  const all = items(450);
  // 移し替えのどの時点で開いても同じになること：移す前・分けた形を書いた後（古いキーを消す前）
  for (const migratedFirst of [false, true]) {
    storage.reset({ queue: all });
    if (migratedFirst) await storage.api.set(queueWrites(null, all).set);
    let last: QueueItem[] = [];
    const stop = watchQueue((q) => {
      last = q;
    });
    if (!migratedFirst) {
      await settled();
      assert.deepEqual(last, all);
      await storage.api.set(queueWrites(null, all).set);
    }
    await storage.api.remove('queue');
    const changed = structuredClone(all);
    changed[449].note = '変えた';
    await save(all, changed);
    await settled();
    assert.deepEqual(last, changed);
    stop();
  }
});

test('足す・外す・変えるを続けて行っても、保存した中身・画面の中身が一致する', async () => {
  // 決まった乱数（失敗したときに同じ並びで確かめられるように）
  let seed = 7;
  const random = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  let queue = items(500);
  let next = 500;
  await save(null, queue);
  let last: QueueItem[] = [];
  let stop = watchQueue((all) => {
    last = all;
  });
  for (let round = 0; round < 150; round++) {
    const after = structuredClone(queue);
    const kind = random(3);
    if (kind === 0) for (let i = random(400); i > 0; i--) after.push(item(next++));
    else if (kind === 1) after.splice(random(after.length + 1), random(450));
    else if (after.length > 0) after[random(after.length)].note = `変えた ${round}`;
    await save(queue, after);
    queue = after;
    if (round % 10 === 0) {
      // 画面を開き直す（読んでいる間に次の書き換えが重なる）
      stop();
      stop = watchQueue((all) => {
        last = all;
      });
    }
    if (round % 7 === 0) {
      await settled();
      assert.deepEqual(last, queue, `${round}回目`);
    }
  }
  await settled();
  assert.deepEqual(last, queue);
  assert.deepEqual((await readStoredQueue()).items, queue);
  const chunks = Math.ceil(queue.length / CHUNK_SIZE);
  assert.deepEqual(storage.keys(), [...Array.from({ length: chunks }, (_, i) => `queue:${i}`), QUEUE_CHUNKS_KEY].sort());
  stop();
});

test('pick を渡すと、選んだ分だけを、変わった後も持ち続ける', async () => {
  const queue = items(450);
  await save(null, queue);
  let last: string[] = [];
  const stop = watchQueue<string>(
    (all) => {
      last = all;
    },
    (i) => (Number(i.id.replace(/\D/g, '')) % 100 === 0 || i.note ? i.id : null),
  );
  await settled();
  const first = last.length;
  assert.ok(first > 0 && first < 10);
  const after = structuredClone(queue);
  after[333].note = '変えた';
  await save(queue, after);
  await settled();
  assert.equal(last.length, first + 1);
  assert.ok(last.includes(after[333].id));
  stop();
});
