// キュー・見張りの一覧の要約（shared/glance.ts）。Service Worker が起きるたびに全体を読まないことと、
// 何が起きても、アイコンの件数と JD2 で落としている件の見届けが、保存してあるキューと合い続けることを確かめる
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { QUEUE_REV_KEY } from '../../src/shared/queue-chunks.ts';
import { glanceOf } from '../../src/shared/queue-glance.ts';
import { summarizeQueue } from '../../src/shared/queue.ts';
import { file, pendingItem, TOKEN, withWorld } from '../support/world.ts';
import type { World } from '../support/world.ts';

const files = (count: number) => Array.from({ length: count }, (_, i) => file(`f${i}`));
const id = (n: number) => pendingItem(file(`f${n}`)).id;

/** 今のキューから、アイコンに出るはずの件数 */
function expectIcon(w: World, when: string): void {
  const { counts } = summarizeQueue(w.queue());
  const remaining = counts.active + counts.waiting;
  assert.equal(w.icon.text, remaining > 0 ? String(remaining) : counts.error > 0 ? '!' : '', when);
  assert.ok(w.icon.title.includes(`残り ${remaining}件`), `${when}: ${w.icon.title}`);
  assert.equal(w.icon.title.includes('失敗'), counts.error > 0, when);
}

/** 置いてある要約が今のキューのものとして使われる（印が合う）なら、中身も今のキューと合っていること */
function expectTrueGlance(w: World, when: string): boolean {
  const kept = w.stored.session.queueGlance as { rev: string | null; value: unknown } | undefined;
  if (!kept || kept.rev !== ((w.stored.local[QUEUE_REV_KEY] as string | undefined) ?? null)) return false;
  assert.deepEqual(kept.value, glanceOf(w.queue()), when);
  return true;
}

/** 起こしてからアイコンが変わるまで進める。キューの全体を読んだ回数を返す */
async function wake(w: World): Promise<number> {
  const before = w.reads('queue:0');
  await w.restart();
  await w.advance(5_000);
  return w.reads('queue:0') - before;
}

test('止まっている間は、起きてもキューの全体を読まない。件数はキューと合っている', async () => {
  await withWorld({ files: files(450) }, async (w) => {
    await w.advance(1_000);
    expectIcon(w, '初め');
    assert.equal(await wake(w), 0);
    expectIcon(w, '前の版が書いたままのキュー（印が無い）');

    await w.send({ type: 'queue.remove', id: id(3) });
    await w.advance(1_000);
    for (let i = 0; i < 3; i++) assert.equal(await wake(w), 0);
    assert.equal(w.icon.text, '449');
    // ポップアップの問い合わせにも、読まずに答える
    const before = w.reads('queue:0');
    assert.deepEqual((await w.send({ type: 'jd.active' })).active, []);
    assert.equal(w.reads('queue:0'), before);
  });
});

test('キューを書いた直後（要約を置く前）に止められたら、次は全体を読んで合わせる', async () => {
  await withWorld({ files: files(5) }, async (w) => {
    await w.advance(1_000);
    w.post({ type: 'queue.remove', id: id(0) });
    await w.advance(100);
    assert.equal(w.queue().length, 4);
    assert.equal(w.icon.text, '5');
    assert.equal(expectTrueGlance(w, '書いた直後'), false);
    assert.equal(await wake(w), 1);
    assert.equal(w.icon.text, '4');
    assert.equal(await wake(w), 0);
    assert.equal(w.icon.text, '4');
  });
});

test('要約を読み書きできなくても、キューの保存・件数・見届けは変わらない', async () => {
  await withWorld({ files: files(3) }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.advance(1_000);
    w.broken.add('session.set');
    await w.send({ type: 'queue.remove', id: id(0) });
    assert.equal(w.queue().length, 2);
    await w.advance(1_000);
    // 古い要約が残っているが、印が違うので使わない
    assert.ok(w.stored.session.queueGlance);
    assert.equal(await wake(w), 1);
    expectIcon(w, '書けない');

    w.broken.clear();
    await w.send({ type: 'queue.start' });
    await w.until('全部ダウンロード中', () => w.queue().every((i) => i.state === 'downloading'));
    await w.send({ type: 'queue.pause' });
    await w.advance(1_000);
    w.broken.add('session.get');
    w.jd.finishAll();
    assert.equal(await wake(w), 1);
    assert.ok(w.queue().every((i) => i.state === 'done'));
    expectIcon(w, '読めない');
  });
});

test('キューを保存できなかったときは、要約も元のキューのまま', async () => {
  await withWorld({ files: files(3) }, async (w) => {
    await w.advance(1_000);
    w.broken.add('local.set');
    await assert.rejects(w.send({ type: 'queue.remove', id: id(0) }));
    w.broken.clear();
    await w.advance(1_000);
    assert.ok(expectTrueGlance(w, '保存の失敗の後'));
    assert.equal(await wake(w), 0);
    assert.equal(w.icon.text, '3');
  });
});

test('落としている件があれば、起き直した後も見回りが全体を読んで見届ける', async () => {
  await withWorld({ files: files(3) }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('全部ダウンロード中', () => w.queue().every((i) => i.state === 'downloading'));
    await w.send({ type: 'queue.pause' });
    await w.advance(1_000);

    assert.equal(await wake(w), 1);
    assert.equal((await w.send({ type: 'jd.active' })).active.length, 3);
    w.jd.finish(w.jd.downloads[0]);
    await wake(w);
    assert.equal(w.queue().filter((i) => i.state === 'done').length, 1);
    w.jd.finishAll();
    await wake(w);
    assert.ok(w.queue().every((i) => i.state === 'done'));
    assert.equal(w.hashes().length, 3);
    expectIcon(w, '見届けた後');
    // 見届け終えたら、また読まなくなる
    assert.equal(await wake(w), 0);
    expectIcon(w, '起き直した後');
  });
});

test('読み込み直し・更新の間に前の版がキューを書き換えても、古い要約を使わない', async () => {
  await withWorld({ files: files(5) }, async (w) => {
    await w.send({ type: 'queue.remove', id: id(0) });
    await w.advance(1_000);
    assert.ok(expectTrueGlance(w, '更新の前'));
    // 印を知らない前の版は、かたまりだけを書く（印は前のまま残る）
    w.stored.local['queue:0'] = w.queue().slice(0, 2);
    await w.reinstall();
    await w.advance(1_000);
    assert.equal(w.icon.text, '2');
    assert.equal(await wake(w), 0);
    assert.equal(w.icon.text, '2');

    // 1つのキーの形（v2.10.1 まで）に戻されていても同じ
    w.stored.local.queue = w.queue().slice(0, 1);
    await w.reinstall();
    await w.advance(1_000);
    assert.equal(w.icon.text, '1');
    assert.ok(!w.storedKeys().includes('queue'));
    assert.equal(await wake(w), 0);
    assert.equal(w.icon.text, '1');
  });
});

test('書き換えが続く間も、要約を置くのは書くたびではなく、アイコンを変えるときだけ', async () => {
  await withWorld({ files: files(60) }, async (w) => {
    await w.advance(1_000);
    let kept = 0;
    let last = w.stored.session.queueGlance;
    for (let i = 0; i < 40; i++) {
      await w.send({ type: 'queue.remove', id: id(i) });
      await w.advance(100);
      if (w.stored.session.queueGlance !== last) kept++;
      last = w.stored.session.queueGlance;
    }
    assert.equal(kept, 0);
    await w.advance(1_000);
    assert.ok(expectTrueGlance(w, '書き換えが止んだ後'));
    assert.equal(w.icon.text, '20');
  });
});

test('足す・外す・開始・一時停止・完了・起き直し・失敗をでたらめに混ぜても、件数と見届けが合い続ける', async () => {
  for (const seed of [1, 2, 3, 4]) {
    // 決まった乱数（失敗したときに同じ並びで確かめられるように）
    let state = seed;
    const random = (n: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * n);
    };
    await withWorld({ files: files(40), legacyQueue: seed % 2 === 0 }, async (w) => {
      w.linkex.addAccount('u1', 'A');
      let skipped = 0;
      const steps: (() => unknown)[] = [
        () => w.post({ type: 'queue.start' }),
        () => w.post({ type: 'queue.pause' }),
        () => w.post({ type: 'queue.removeMany', ids: [id(random(40)), id(random(40))] }),
        () =>
          w.post({
            type: 'queue.addFiles',
            token: TOKEN,
            shareName: '共有',
            files: [random(40), random(40)].map((n) => ({ ...file(`f${n}`), folders: [] })),
            collapseRoot: false,
          }),
        () => w.post({ type: 'queue.clearFinished' }),
        () => w.jd.finishAll(),
        () => w.broken.add(random(2) ? 'session.set' : 'session.get'),
        () => w.broken.clear(),
        () => w.reinstall(),
        () => w.restart(random(60_000)),
        () => w.restart(random(60_000)),
      ];
      for (let round = 0; round < 120; round++) {
        const when = `乱数 ${seed} の ${round}回目`;
        await steps[random(steps.length)]();
        await w.advance(random(4) * random(400));
        expectTrueGlance(w, when);
        if (round % 10 !== 9) continue;
        // 区切りまで進めて止め、起き直しても合うことを確かめる
        w.broken.clear();
        await w.advance(1_000);
        await w.send({ type: 'queue.pause' });
        await w.advance(20_000);
        w.jd.finishAll();
        const reads = await wake(w);
        assert.equal(w.queue().filter((i) => i.state === 'downloading').length, 0, `${when}: 見届け`);
        expectIcon(w, when);
        if (reads === 0) skipped++;
        assert.equal(await wake(w), 0, when);
        expectIcon(w, `${when}: もう一度起きた後`);
      }
      assert.ok(skipped < 12, '落としている件があるときの見届けも通っている');
    });
  }
});

test('見張りの一覧は、読む時刻が来るまで全体を読まない。来たら読み直し、変えた中身も使う', async () => {
  await withWorld({ files: files(2), settings: { watchIntervalHours: 3 } }, async (w) => {
    await w.send({ type: 'watch.add', text: `https://linkex.io/f/${TOKEN}`, mode: 'notify' });
    await w.restart();
    await w.advance(1_000);
    const before = w.reads('watches');
    for (let i = 0; i < 3; i++) await wake(w);
    assert.equal(w.reads('watches'), before);

    // 印が変わるので、扱いを変えた後の1回だけ読む
    await w.send({ type: 'watch.setMode', token: TOKEN, mode: 'add' });
    const changed = w.reads('watches');
    for (let i = 0; i < 3; i++) await wake(w);
    assert.equal(w.reads('watches'), changed + 1);

    w.linkex.addShare(TOKEN, '共有', files(3));
    await w.restart(3 * 3_600_000);
    await w.until('新着がキューに入る', () => w.queue().length === 3);
    await w.advance(1_000);
    const read = w.reads('watches');
    await wake(w);
    await wake(w);
    assert.ok(w.reads('watches') - read <= 1);

    // 間隔を縮めたら、一覧を書き換えていなくても、その間隔で読む
    w.linkex.addShare(TOKEN, '共有', files(4));
    await w.send({ type: 'settings.set', patch: { watchIntervalHours: 1 } });
    await w.restart(3_600_000);
    await w.until('新着がキューに入る', () => w.queue().length === 4);
  });
});
