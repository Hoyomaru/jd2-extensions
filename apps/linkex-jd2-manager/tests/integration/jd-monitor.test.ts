import assert from 'node:assert/strict';
import { test } from 'vitest';
import { file, withWorld } from '../support/world.ts';
import type { World } from '../support/world.ts';

const MINUTE = 60_000;
const SIZE = 1_000_000;

/** a を JD2 に渡し、ダウンロード中になったところから始める */
async function downloading(fn: (w: World) => Promise<void>): Promise<void> {
  await withWorld({ files: [file('a', SIZE)] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => w.item('a').state === 'downloading');
    await fn(w);
  });
}

test('途中で切れたまま完了にされた件は、JD2 から消して新しい URL で取り直す', async () => {
  await downloading(async (w) => {
    const first = w.jd.downloads[0];
    w.jd.finish(first, SIZE / 2);
    await w.until('渡し直す', () => w.jd.handed.length === 2 && w.item('a').state === 'downloading');
    assert.equal(w.item('a').attempts, 1);
    assert.equal(w.jd.downloads.length, 1);
    assert.notEqual(w.jd.handed[0].url, w.jd.handed[1].url);
    assert.deepEqual(w.hashes(), []);

    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.equal(w.item('a').state, 'done');
  });
});

test('3回続けて切れたらエラーにする', async () => {
  await downloading(async (w) => {
    for (let n = 1; n <= 3; n++) {
      await w.until(`${n}回目を渡す`, () => w.jd.handed.length === n && w.item('a').state === 'downloading');
      w.jd.finish(w.jd.downloads[0], SIZE / 2);
      await w.until(`${n}回目の失敗`, () => w.item('a').attempts === n);
    }
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.equal(w.item('a').state, 'error');
    assert.equal(w.jd.handed.length, 3);
  });
});

test('受け取り終える前に JD2 の一覧から消えたら、完了にせずエラーにする', async () => {
  await downloading(async (w) => {
    Object.assign(w.jd.downloads[0], { bytesLoaded: 1_000, speed: 0, running: false });
    await w.advance(5_000);
    w.jd.downloads = [];
    await w.until('エラー', () => w.item('a').state === 'error', 2 * MINUTE);
    assert.deepEqual(w.hashes(), []);
    assert.match(w.item('a').error ?? '', /受け取り終える前に消えました/);
  });
});

test('JD2 でスキップされた件があっても残りを進め、残りがそれだけになったら知らせる', async () => {
  await withWorld({ files: [file('a', SIZE), file('b', SIZE)], settings: { maxDownloads: 1 } }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    const titles = () => w.notifications.map((n) => n.title);
    await w.send({ type: 'queue.start' });
    await w.until('a を渡す', () => w.item('a').state === 'downloading');
    const a = w.jd.downloads[0];
    Object.assign(a, { skipped: true, running: false, speed: 0 });
    await w.until('b を渡す', () => w.item('b').state === 'downloading');
    assert.equal(w.item('a').state, 'downloading');
    assert.equal(titles().filter((t) => t === 'JD2で止められている件があります').length, 1);

    w.jd.finish(w.jd.downloads[1]);
    await w.until('残りは a だけ', () => titles().includes('残りは、JD2で止められている件だけです'));
    await w.until('待機中になる', () => w.engine().status === 'waiting');
    assert.match(w.engine().message, /無効・スキップ 1件.*「止まっている 1件を再開」/);
    // 知らせにも、続け方（専用ページのボタン）を書く
    const held = w.notifications.filter((n) => n.id === 'held');
    assert.equal(held.length, 2);
    for (const n of held) assert.match(n.message, /「止まっている 1件を再開」/);
    const notices = titles().length;
    await w.advance(MINUTE);
    assert.equal(titles().length, notices);

    // JD2 で有効に戻せば、続きを見届けて終わる
    Object.assign(a, { skipped: false, running: true, speed: 1_000 });
    await w.until('メモが消える', () => w.item('a').note === undefined);
    w.jd.finish(a);
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.equal(w.item('a').state, 'done');
  });
});

test('10分進まなければ止めて動かし直し、さらに10分進まなければ取り直す', async () => {
  await downloading(async (w) => {
    Object.assign(w.jd.downloads[0], { bytesLoaded: 1_000, speed: 0, running: true });
    await w.until('動かし直す', () => w.jd.count('downloadsV2/setEnabled') === 2, 11 * MINUTE);
    assert.equal(w.jd.downloads[0].enabled, true);
    assert.equal(w.item('a').attempts, 0);
    await w.until('渡し直す', () => w.jd.handed.length === 2, 12 * MINUTE);
    assert.equal(w.item('a').attempts, 1);
  });
});

test('JD2 に3分つながらなければ全体を止め、「開始」し直したら渡した分を見届ける', async () => {
  await downloading(async (w) => {
    w.jd.online = false;
    await w.advance(2 * MINUTE);
    assert.equal(w.engine().paused, false);
    await w.until('止まる', () => w.engine().status === 'stopped', 5 * MINUTE);
    assert.deepEqual([w.item('a').state, w.item('a').attempts], ['downloading', 0]);

    w.jd.online = true;
    w.jd.finishAll();
    await w.send({ type: 'queue.start' });
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.equal(w.item('a').state, 'done');
    assert.equal(w.jd.handed.length, 1);
  });
});

/** JD2 を止めて、全体が止まるまで進める */
async function stopByJd(w: World): Promise<void> {
  w.jd.online = false;
  await w.until('止まる', () => w.engine().status === 'stopped', 5 * MINUTE);
}

test('JD2 につながらずに止まったら、つながった後の見回りで自動で再開し、知らせる', async () => {
  await downloading(async (w) => {
    await stopByJd(w);
    assert.match(w.engine().message, /自動で再開します/);
    // まだつながらない間は止まったまま。知らせも増やさない
    const notices = w.notifications.length;
    await w.tick();
    assert.equal(w.engine().status, 'stopped');
    // Service Worker が止まっても、止まった理由は残っている
    await w.restart();
    await w.advance(5_000);
    assert.deepEqual([w.engine().status, w.notifications.length], ['stopped', notices]);

    // JD2 が起動していないうちに「開始」を押しても、自動の再開は残る
    await assert.rejects(w.send({ type: 'queue.start' }));
    w.jd.online = true;
    w.jd.finishAll();
    await w.tick();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.equal(w.item('a').state, 'done');
    assert.equal(w.jd.handed.length, 1);
    assert.ok(w.notifications.some((n) => n.title === '処理を再開しました'));
  });
});

test('設定がオフのとき・自分で一時停止したときは、JD2 につながっても再開しない', async () => {
  await downloading(async (w) => {
    await w.send({ type: 'settings.set', patch: { autoResumeJd: false } });
    await stopByJd(w);
    assert.ok(!w.engine().message.includes('自動で再開します'));
    w.jd.online = true;
    await w.tick();
    assert.equal(w.engine().status, 'stopped');

    // オンに戻しても、その後で自分で一時停止していれば再開しない
    await w.send({ type: 'settings.set', patch: { autoResumeJd: true } });
    await w.send({ type: 'queue.pause' });
    await w.tick();
    assert.deepEqual([w.engine().paused, w.engine().status], [true, 'paused']);
  });
});

/** 60件（うち1件は書庫）を落とし終える */
async function finishMany(settings: object, fn: (w: World) => Promise<void>): Promise<void> {
  const files = Array.from({ length: 60 }, (_, i) => file(`f${i}`, SIZE));
  files[0].name = 'f0.zip';
  await withWorld({ files, settings: { maxDownloads: 16, parallelItems: 6, ...settings } }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    for (let i = 0; i < 200 && w.engine().status !== 'finished'; i++) {
      w.jd.finishAll();
      await w.advance(1_000);
    }
    assert.ok(w.queue().every((i) => i.state === 'done'));
    assert.equal(w.jd.handed.length, 60);
    await fn(w);
  });
}

test('完了した件は、まとめて JD2 の一覧から外す。ファイルは消さず、書庫は残す', async () => {
  await finishMany({}, async (w) => {
    // 50件たまったときに外し、全部終わったら残りも外す
    await w.until('残りも外す', () => w.jd.downloads.length === 1);
    for (const c of w.jd.cleanups) assert.deepEqual([c.action, c.mode], ['DELETE_FINISHED', 'REMOVE_LINKS_ONLY']);
    assert.ok(w.jd.cleanups[0].ids.length >= 50);
    assert.deepEqual(
      w.jd.downloads.map((l) => l.name),
      ['f0.zip'],
    );
    assert.equal(w.hashes().length, 60);
  });
});

test('設定がオフなら、完了した件を JD2 の一覧に残す', async () => {
  await finishMany({ tidyJdList: false }, async (w) => {
    assert.equal(w.jd.cleanups.length, 0);
    assert.equal(w.jd.downloads.length, 60);
  });
});

test('ダウンロード中の進み具合は、30秒に1回までしか保存しない', async () => {
  await downloading(async (w) => {
    await w.advance(5_000);
    const before = w.writes('queue:0');
    for (let i = 0; i < 60; i++) {
      w.jd.downloads[0].bytesLoaded += 1_000;
      await w.advance(1_000);
    }
    assert.ok(w.writes('queue:0') - before <= 3, `1分間の保存回数: ${w.writes('queue:0') - before}`);
    assert.ok((w.item('a').completedLength ?? 0) > 0);
  });
});

test('JD2 で無効・スキップにされた件をまとめて再開すると、続きを見届けて終わる', async () => {
  await withWorld({ files: [file('a', SIZE), file('b', SIZE), file('c', SIZE)] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('3件ともダウンロード中', () => w.queue().every((i) => i.state === 'downloading'));
    const [a, b] = w.jd.downloads;
    Object.assign(a, { skipped: true, running: false, speed: 0 });
    Object.assign(b, { enabled: false, running: false, speed: 0 });
    await w.until('止まったと気づく', () => w.queue().filter((i) => i.note?.startsWith('JD2で無効・スキップ')).length === 2);
    assert.equal(await w.send({ type: 'queue.resumeHeld' }), 2);
    assert.deepEqual([a.skipped, b.enabled], [false, true]);
    await w.until('メモが消える', () => w.queue().every((i) => i.note === undefined));
    assert.equal(await w.send({ type: 'queue.resumeHeld' }), 0);
    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
  });
});
