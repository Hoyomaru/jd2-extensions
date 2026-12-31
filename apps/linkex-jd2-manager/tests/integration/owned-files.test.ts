// 道具（tools/linkex-owned）が拡張機能のフォルダに置いた記録の取り込み
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { file, withWorld } from '../support/world.ts';
import type { World } from '../support/world.ts';

const data = (at: number, hashes: object) =>
  JSON.stringify({ kind: 'linkex-jd2/downloaded-hashes', version: 1, exportedAt: at, hashes });
const put = (w: World, at: number, hashes: object) => {
  w.extension.files['owned-data.json'] = data(at, hashes);
  w.extension.files['owned.json'] = JSON.stringify({ exportedAt: at });
};
const check = async (w: World) => {
  await w.tick();
  await w.advance(1_000);
};
const records = (w: World) => w.hashRecords();
const notices = (w: World) => w.notifications.filter((n) => n.id === 'owned');
const mine = (at: number) => ({ name: '手元にあるファイル', at });

test('置いた記録を1回だけ取り込み、元からある記録は変えない', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    await w.send({ type: 'hashes.import', hashes: { old_1: { name: '元の名前.mp4', at: 5 } } });
    put(w, 100, { old_1: mine(9), new_2: mine(9) });
    await check(w);
    assert.deepEqual(records(w), { old_1: { name: '元の名前.mp4', at: 5 }, new_2: mine(9) });
    assert.match(notices(w)[0]!.message, /^2件のうち、新しい 1件/);

    // 消した後に、同じ記録を勝手に戻さない
    await w.send({ type: 'hashes.clear' });
    await check(w);
    assert.deepEqual(records(w), {});
    assert.equal(notices(w).length, 1);

    // 作り直したら、また取り込む
    put(w, 200, { new_3: mine(9) });
    await check(w);
    assert.deepEqual(Object.keys(records(w)), ['new_3']);
  });
});

test('書いている途中の記録は取り込まず、書き終わってから取り込む', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.extension.files['owned.json'] = JSON.stringify({ exportedAt: 100 });
    for (const text of [undefined, '{"kind":', data(200, { x_1: mine(1) })]) {
      if (text !== undefined) w.extension.files['owned-data.json'] = text;
      await check(w);
      assert.deepEqual(records(w), {});
    }
    w.extension.files['owned.json'] = JSON.stringify({ exportedAt: 200 });
    await check(w);
    assert.deepEqual(Object.keys(records(w)), ['x_1']);
  });
});
