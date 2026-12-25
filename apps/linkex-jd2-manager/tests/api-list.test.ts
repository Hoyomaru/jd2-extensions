import assert from 'node:assert/strict';
import { test } from 'vitest';
import { apiList } from '../src/shared/api-list.ts';
import { describeError } from '../src/shared/error-text.ts';

test('一覧の並びを取り出す。空と null（件数なし）は空の一覧', () => {
  assert.deepEqual(apiList({ list: [1, 2] }), [1, 2]);
  assert.deepEqual(apiList({ list: [] }), []);
  assert.deepEqual(apiList({ list: null }), []);
  assert.deepEqual(apiList({ list: null, pagination: { total: 0 } }), []);
});

test('思っていない形の応答は、空の一覧とみなさず失敗にする', async () => {
  for (const data of [undefined, null, 'html', {}, { files: [] }, { list: {} }, { list: null, pagination: { total: 3 } }]) {
    await assert.rejects(async () => apiList(data), /bad_list/);
  }
  assert.match(describeError('bad_list'), /思っていない形/);
});
