import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { addHashes, allHashes, HASHES_NEW_KEY, hashChange, replaceHashes, watchHashes } from '../src/shared/hash-store.ts';
import { HASHES_KEY } from '../src/shared/queue.ts';
import type { HashRecords } from '../src/shared/records-io.ts';

const rec = (name: string, at = 1) => ({ name, at });
const g = globalThis as any;
const realChrome = g.chrome;
afterEach(() => {
  g.chrome = realChrome;
});

test('足すときは、足した分のキーだけを書く', () => {
  const base = { a: rec('a') };
  const { next, set } = addHashes({ base, added: { b: rec('b') } }, { c: rec('c') });
  assert.deepEqual(set, { [HASHES_NEW_KEY]: { b: rec('b'), c: rec('c') } });
  assert.equal(next.base, base);
  assert.deepEqual(Object.keys(allHashes(next)), ['a', 'b', 'c']);
});

test('たまったら、1回の書き込みで本体へまとめる', () => {
  const { next, set } = addHashes({ base: { a: rec('a') }, added: { b: rec('b') } }, { c: rec('c') }, 2);
  const all = { a: rec('a'), b: rec('b'), c: rec('c') };
  assert.deepEqual(set, { [HASHES_KEY]: all, [HASHES_NEW_KEY]: {} });
  assert.deepEqual(next, { base: all, added: {} });
});

test('同じ中身を足し直したら、新しい時刻のほうになる', () => {
  const { next } = addHashes({ base: { a: rec('a', 1) }, added: {} }, { a: rec('a', 9) });
  assert.equal(allHashes(next).a.at, 9);
});

test('変わり方を見分ける', () => {
  const change = (oldValue: unknown, newValue: unknown) => hashChange({ [HASHES_NEW_KEY]: { oldValue, newValue } });
  assert.equal(hashChange({ events: {} }), null);
  assert.deepEqual(change(undefined, { a: rec('a') }), ['a']);
  assert.deepEqual(change({ a: rec('a') }, { a: rec('a'), b: rec('b') }), ['a', 'b']);
  assert.equal(change({ a: rec('a') }, {}), 'reload');
  assert.equal(change({ a: rec('a') }, undefined), 'reload');
  assert.equal(hashChange({ [HASHES_KEY]: { newValue: {} } }), 'reload');
});

test('画面には全体が届く。読んでいる間の変化も、足した分だけにあった記録を消したのも、取りこぼさない', async () => {
  const data: Record<string, HashRecords> = { [HASHES_KEY]: { a: rec('a') } };
  let listener: (c: Record<string, unknown>, area: string) => void = () => undefined;
  /** 本物と同じく、中身が変わったキーだけを知らせる */
  const write = (values: Record<string, HashRecords>) => {
    const changes: Record<string, unknown> = {};
    for (const [k, newValue] of Object.entries(values)) {
      if (JSON.stringify(data[k]) === JSON.stringify(newValue)) continue;
      changes[k] = { oldValue: data[k], newValue };
      data[k] = newValue;
    }
    listener(changes, 'local');
  };
  let first = true;
  g.chrome = {
    storage: {
      onChanged: { addListener: (fn: typeof listener) => (listener = fn) },
      local: {
        get: async () => {
          const found = structuredClone(data);
          if (first) {
            first = false;
            write({ [HASHES_NEW_KEY]: { b: rec('b') } });
          }
          return found;
        },
      },
    },
  };
  const seen: string[] = [];
  watchHashes((h) => seen.push(Object.keys(h).join()));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(seen, ['a,b']);
  write(addHashes({ base: data[HASHES_KEY], added: data[HASHES_NEW_KEY] }, { c: rec('c') }).set);
  write(replaceHashes({ a: rec('a') }).set);
  assert.deepEqual(seen, ['a,b', 'a,b,c', 'a']);
});
