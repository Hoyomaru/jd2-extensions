import assert from 'node:assert/strict';
import { test } from 'vitest';
import { finishedShares } from '../src/shared/clear-shares.ts';
import type { ItemState } from '../src/shared/queue.ts';

const items = (...list: [string, ItemState][]) => list.map(([shareToken, state]) => ({ shareToken, state }));

test('全部が完了・省略の共有だけを選ぶ。失敗や途中の件が1つでもあれば選ばない', () => {
  const all = items(
    ['done', 'done'],
    ['done', 'skipped'],
    ['failed', 'done'],
    ['failed', 'error'],
    ['going', 'downloading'],
    ['going', 'done'],
    ['waiting', 'pending'],
  );
  assert.deepEqual([...finishedShares(all)], ['done']);
  assert.deepEqual([...finishedShares([])], []);
});

test('残す共有（見張り中）は、終わっていても選ばない', () => {
  assert.deepEqual([...finishedShares(items(['a', 'done'], ['b', 'done']), new Set(['a']))], ['b']);
});
