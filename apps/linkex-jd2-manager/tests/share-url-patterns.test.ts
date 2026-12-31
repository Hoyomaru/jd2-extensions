import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'vitest';
import { parseShareToken } from '../src/shared/share-url';

const patterns = (path: string) =>
  [...fs.readFileSync(new URL(path, import.meta.url), 'utf8').matchAll(/'(https:\/\/[^']+\/)\*'/g)].map((m) => m[1]).sort();

const want = ['www.linkex.io', 'linkex.io', 'l2e.click', 'www.l2e.click']
  .flatMap((host) => ['f', 'd', 's'].map((kind) => `https://${host}/${kind}/`))
  .sort();

test('共有ページのパネルと右クリックは、どのドメインと種類の組み合わせでも働く', () => {
  assert.deepEqual(patterns('../src/entrypoints/content.ts'), want);
  assert.deepEqual(patterns('../src/background/menus.ts'), want);
});

test('パネルを出すページの URL は、どれもトークンを読み取れる', () => {
  for (const url of want) assert.equal(parseShareToken(`${url}abc123`), 'abc123', url);
});
