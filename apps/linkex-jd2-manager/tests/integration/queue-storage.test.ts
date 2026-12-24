import assert from 'node:assert/strict';
import { test } from 'vitest';
import { queueWrites } from '../../src/shared/queue-chunks.ts';
import { file, pendingItem, withWorld } from '../support/world.ts';

const files = (count: number) => Array.from({ length: count }, (_, i) => file(`f${i}`));

test('v2.10.1 までのキュー（1つのキー）は、起きたときに分けた形へ移り、続きから最後まで進む', async () => {
  await withWorld({ files: files(3), legacyQueue: true }, async (w) => {
    w.linkex.addAccount('u1', 'a');
    await w.until('移し替えが終わる', () => !w.storedKeys().includes('queue'));
    assert.deepEqual(
      w.queue().map((i) => i.sourceFileId),
      ['f0', 'f1', 'f2'],
    );
    await w.send({ type: 'queue.start' });
    await w.until('全部ダウンロード中', () => w.queue().every((i) => i.state === 'downloading'));
    await w.restart();
    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.ok(w.queue().every((i) => i.state === 'done'));
    assert.ok(!w.storedKeys().includes('queue'));
    // JD2 に渡したのは1回ずつ
    assert.equal(w.jd.handed.length, 3);
  });
});

test('起きるのと同時にキューを書き換えても、移し替えと重ならない', async () => {
  await withWorld({ files: files(3), legacyQueue: true }, async (w) => {
    await w.send({ type: 'queue.remove', id: pendingItem(file('f1')).id });
    await w.until('移し替えが終わる', () => !w.storedKeys().includes('queue'));
    assert.deepEqual(
      w.queue().map((i) => i.sourceFileId),
      ['f0', 'f2'],
    );
  });
});

test('1件の書き換えでは、ほかのかたまりを書かない', async () => {
  await withWorld({ files: files(450) }, async (w) => {
    assert.equal(Object.keys(queueWrites(null, w.queue()).set).length, 4);
    await w.send({ type: 'queue.remove', id: pendingItem(file('f449')).id });
    assert.equal(w.queue().length, 449);
    assert.deepEqual(['queue:0', 'queue:1', 'queue:2'].map(w.writes), [0, 0, 1]);
  });
});

test('1件終わっても、ダウンロード済みの記録の本体は書き直さない。起き直しても重複を省ける', async () => {
  await withWorld({ files: [...files(2), { ...file('copy'), hash: file('f0').hash }] }, async (w) => {
    w.linkex.addAccount('u1', 'a');
    await w.send({ type: 'hashes.import', hashes: { old: { name: 'old.mp4', at: 1 } } });
    const before = w.writes('downloadedHashes');
    await w.send({ type: 'queue.remove', id: pendingItem(file('copy')).id });
    await w.send({ type: 'queue.start' });
    await w.until('全部ダウンロード中', () => w.queue().every((i) => i.state === 'downloading'));
    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.deepEqual(w.hashes().sort(), [file('f0').hash, file('f1').hash, 'old'].sort());
    assert.equal(w.writes('downloadedHashes'), before);
    await w.restart();
    // 足した分だけにある記録も消せて、残りは残る
    assert.equal(await w.send({ type: 'hashes.remove', hashes: [file('f0').hash] }), 1);
    assert.deepEqual(w.hashes().sort(), [file('f1').hash, 'old'].sort());
    await w.send({ type: 'hashes.clear' });
    assert.deepEqual(w.hashes(), []);
  });
});

test('JD2 の一覧を取るのに時間がかかるときは、画面の確認では取り直さずに使い回す', async () => {
  await withWorld({ files: files(1) }, async (w) => {
    w.linkex.addAccount('u1', 'a');
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => w.queue()[0].state === 'downloading');
    await w.send({ type: 'queue.pause' });
    await w.advance(10_000);
    const lists = () => w.jd.count('downloadsV2/queryLinks');
    const before = lists();
    const release = w.hold('downloadsV2/queryLinks');
    const first = w.send({ type: 'jd.active' });
    await w.advance(400);
    release();
    assert.equal((await first).active.length, 1);
    assert.equal(lists(), before + 1);
    // 0.4秒かかったので、4秒ほどは使い回す
    await w.advance(2_500);
    await w.send({ type: 'jd.active' });
    assert.equal(lists(), before + 1);
    await w.advance(2_500);
    await w.send({ type: 'jd.active' });
    assert.equal(lists(), before + 2);
  });
});
