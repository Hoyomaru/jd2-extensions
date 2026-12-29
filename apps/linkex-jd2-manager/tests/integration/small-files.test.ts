/**
 * 小さいファイルの多い共有で、JD2 の手を空けないためのしくみ（終わる頃に見に行く・「JD2に渡しておく数」を超えて渡す・
 * JD2 の読み取りを待つだけの件を「同時に処理する数」に入れない）と、そのしくみの下でも二重に渡さないこと
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { Settings } from '../../src/shared/settings.ts';
import { file, withWorld } from '../support/world.ts';
import type { World } from '../support/world.ts';

const MB = 1024 * 1024;
const MINUTE = 60_000;
const files = (n: number, size = 1_000) => Array.from({ length: n }, (_, i) => file(`f${i}`, size));

/** n 件の共有を取り始めてから fn を動かす */
const started = (n: number, size: number, settings: Partial<Settings>, fn: (w: World) => Promise<void>) =>
  withWorld({ files: files(n, size), settings }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await fn(w);
  });

/** JD2 に渡したものを次々に終わらせながら、全部終わるまで進め、どのファイルも1回ずつ渡したことを確かめる */
async function finishOnceEach(w: World, count: number): Promise<void> {
  const finished = () => {
    w.jd.finishAll();
    return w.engine().status === 'finished';
  };
  await w.until('全部終わる', finished, 10 * MINUTE);
  assert.equal(w.jd.handed.length, count);
  assert.equal(new Set(w.jd.handed.map((h) => h.name)).size, count);
  assert.ok(w.queue().every((i) => i.state === 'done' && !i.handing));
}

// ---------- 「JD2に渡しておく数」を超えて渡す ----------

test('小さい件は、「JD2に渡しておく数」を超えて 16 件まで渡し、空いた分だけ足す', async () => {
  await started(20, 1_000, {}, async (w) => {
    await w.until('16件を渡す', () => w.jd.handed.length === 16);
    await w.advance(10_000);
    assert.equal(w.jd.handed.length, 16);

    w.jd.finish(w.jd.downloads[0]);
    await w.until('空いた分を渡す', () => w.jd.handed.length === 17, 5_000);
    await finishOnceEach(w, 20);
  });
});

test('多めに渡すのは、渡してある分の合計が 64MB まで。大きい件は「JD2に渡しておく数」のまま', async () => {
  for (const [size, expected] of [
    [10 * MB, 6],
    [30 * MB, 3],
    [1024 * MB, 3],
  ]) {
    await started(10, size, {}, async (w) => {
      await w.until(`${expected}件を渡す`, () => w.jd.handed.length === expected);
      await w.advance(10_000);
      assert.equal(w.jd.handed.length, expected, `${size / MB}MB`);
    });
  }
});

test('「JD2に渡しておく数」を初期値より減らした人と、強制開始の人には、多めに渡さない', async () => {
  for (const [settings, expected] of [
    [{ maxDownloads: 1 }, 1],
    [{ maxDownloads: 2 }, 2],
    [{ forceStart: true }, 3],
  ] as const) {
    await started(6, 1_000, settings, async (w) => {
      await w.until(`${expected}件を渡す`, () => w.jd.handed.length === expected);
      await w.advance(10_000);
      assert.equal(w.jd.handed.length, expected, JSON.stringify(settings));
      // JD2 の中に同時にある数も、最後まで超えない
      let most = 0;
      const step = () => {
        const active = w.jd.downloads.filter((l) => !l.finished);
        most = Math.max(most, active.length);
        if (active[0]) w.jd.finish(active[0]);
        return w.engine().status === 'finished';
      };
      await w.until('全部終わる', step, 5 * MINUTE);
      assert.equal(most, expected, JSON.stringify(settings));
      assert.equal(w.jd.handed.length, 6);
    });
  }
});

// ---------- 「同時に処理する数」に入れない ----------

test('JD2 が URL を読み取るのを待っている間に、次の件の URL を発行する。JD2 に渡しておく数は超えない', async () => {
  await started(20, 1_000, { parallelItems: 1 }, async (w) => {
    const release = w.hold('linkgrabberv2/queryLinks');
    await w.until('16件ぶんの URL', () => w.linkex.count('shareFileGet') === 16, 30_000);
    await w.advance(5_000);
    assert.equal(w.linkex.count('shareFileGet'), 16);
    release();
    await finishOnceEach(w, 20);
  });
});

test('保存してから取る件は、JD2 の読み取りを待つ間も「同時に処理する数」に数える（後でコピーを消すため）', async () => {
  await started(6, 1_000, { directDownload: false, parallelItems: 2 }, async (w) => {
    const release = w.hold('linkgrabberv2/queryLinks');
    await w.until('2件を保存', () => w.linkex.count('copyFromShare') === 2);
    await w.advance(20_000);
    assert.equal(w.linkex.count('copyFromShare'), 2);
    release();
    await finishOnceEach(w, 6);
  });
});

// ---------- 終わる頃に見に行く ----------

test('小さい件が終わったら、3秒を待たずに気づく。大きい件ばかりなら、一覧を取るのは3秒ごとのまま', async () => {
  const LIST = 'downloadsV2/queryLinks';
  await started(1, 1_000, {}, async (w) => {
    await w.until('渡す', () => w.jd.downloads.length === 1);
    w.jd.finishAll();
    await w.until('完了に気づく', () => w.queue()[0].state === 'done', 1_000);
  });
  await started(3, 1024 * MB, {}, async (w) => {
    await w.until('渡す', () => w.queue().every((i) => i.state === 'downloading'));
    for (const l of w.jd.downloads) l.speed = 30 * MB;
    const before = w.jd.count(LIST);
    await w.advance(30_000);
    assert.ok(w.jd.count(LIST) - before <= 11, `${w.jd.count(LIST) - before}回`);
  });
});

test('もうすぐ終わるはずの件がいつまでも終わらなければ、一覧を取る間隔を3秒まで戻す', async () => {
  await started(1, 1_000, {}, async (w) => {
    await w.until('渡す', () => w.queue()[0].state === 'downloading');
    await w.advance(30_000);
    const before = w.jd.count('downloadsV2/queryLinks');
    await w.advance(30_000);
    const count = w.jd.count('downloadsV2/queryLinks') - before;
    assert.ok(count >= 9 && count <= 11, `${count}回`);
  });
});

// ---------- 途中で止まる・外される・切れる ----------

test('何件も渡している最中に、一時停止してすぐ開始しても、二重に渡さず、枠も減らない', async () => {
  await started(24, 1_000, {}, async (w) => {
    const release = w.hold('linkgrabberv2/queryLinks');
    await w.until('16件ぶんの URL', () => w.linkex.count('shareFileGet') === 16);
    await w.send({ type: 'queue.pause' });
    await w.advance(5_000);
    // 担当がいる間は、止めた後に新しい件を始めない
    assert.equal(w.linkex.count('shareFileGet'), 16);
    await w.send({ type: 'queue.start' });
    await w.advance(5_000);
    assert.equal(w.linkex.count('shareFileGet'), 16);
    release();
    // 渡していた分を数えたままにしていれば、ここで 16 件より少なくなる
    await w.until('16件を渡す', () => w.queue().filter((i) => i.state === 'downloading').length === 16);
    await finishOnceEach(w, 24);
    assert.equal(w.linkex.count('shareFileGet'), 24);
  });
});

test('渡している最中に一時停止したら、渡し終えたところで止まる。開始したら残りを続ける', async () => {
  await started(24, 1_000, {}, async (w) => {
    const release = w.hold('linkgrabberv2/queryLinks');
    await w.until('16件ぶんの URL', () => w.linkex.count('shareFileGet') === 16);
    await w.send({ type: 'queue.pause' });
    release();
    await w.advance(MINUTE);
    assert.deepEqual([w.jd.handed.length, w.linkex.count('shareFileGet')], [16, 16]);
    await w.send({ type: 'queue.start' });
    await finishOnceEach(w, 24);
  });
});

test('渡している最中に件を外しても、枠は減らず、残りは1回ずつ渡す', async () => {
  await started(24, 1_000, {}, async (w) => {
    const release = w.hold('linkgrabberv2/queryLinks');
    await w.until('16件ぶんの URL', () => w.linkex.count('shareFileGet') === 16);
    const removed = w.queue().slice(0, 8);
    await w.send({ type: 'queue.removeMany', ids: removed.map((i) => i.id) });
    release();
    await w.until('16件を渡す', () => w.queue().filter((i) => i.state === 'downloading').length === 16);
    const finished = () => {
      w.jd.finishAll();
      return w.engine().status === 'finished';
    };
    await w.until('全部終わる', finished, 10 * MINUTE);
    assert.equal(w.queue().length, 16);
    const names = w.jd.handed.map((h) => h.name);
    assert.equal(new Set(names).size, names.length);
    assert.ok(w.queue().every((i) => i.state === 'done' && names.includes(i.name)));
  });
});

test('渡している最中に Service Worker が止まっても、二重に渡さない', async () => {
  for (const target of ['linkgrabberv2/queryLinks', 'linkgrabberv2/moveToDownloadlist']) {
    await started(24, 1_000, {}, async (w) => {
      const release = w.hold(target);
      await w.until('16件ぶんの URL', () => w.linkex.count('shareFileGet') === 16);
      await w.advance(1_000);
      await w.restart();
      release();
      await finishOnceEach(w, 24);
    });
  }
});

test('渡している最中に JD2 が落ちても、つながったら二重に渡さずに続ける', async () => {
  for (const target of ['linkgrabberv2/queryLinks', 'linkgrabberv2/moveToDownloadlist']) {
    await started(24, 1_000, {}, async (w) => {
      const release = w.hold(target);
      await w.until('16件ぶんの URL', () => w.linkex.count('shareFileGet') === 16);
      await w.advance(1_000);
      w.jd.online = false;
      release();
      await w.advance(20_000);
      w.jd.online = true;
      await finishOnceEach(w, 24);
    });
  }
});

test('渡している最中にアカウントが切り替わっても、二重に渡さず、残りは新しいアカウントで取る', async () => {
  await started(24, 1_000, {}, async (w) => {
    w.linkex.addAccount('u2', 'B');
    const release = w.hold('linkgrabberv2/moveToDownloadlist');
    await w.until('16件ぶんの URL', () => w.linkex.count('shareFileGet') === 16);
    w.linkex.currentUid = 'u2';
    await w.advance(2 * MINUTE);
    release();
    await finishOnceEach(w, 24);
    assert.equal(w.jd.handed.filter((h) => h.url.includes('/u2/')).length, 8);
  });
});
