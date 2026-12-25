// 受け口に届いたリンクをキューに足す（取りに行く決まりそのもののテストは tests/inbox.test.ts）
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { file, INBOX_URL, TOKEN, withWorld } from '../support/world.ts';

const SHARE = `https://www.linkex.io/f/${TOKEN}`;

test('設定に接続先を入れるとすぐ取りに行き、キューに足して開始し、結果を返して知らせる', async () => {
  await withWorld({ files: [] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.addShare('fresh1', '届いた共有', [file('a'), file('b')]);
    w.inbox.put('https://linkex.io/f/fresh1');
    await w.tick();
    assert.equal(w.inbox.calls, 0);

    const saved = await w.send({ type: 'settings.set', patch: { inboxUrl: '127.0.0.1:8750' } });
    assert.equal(saved.inboxUrl, INBOX_URL);
    await w.until('受け口への返事', () => w.inbox.results.length === 1);
    assert.match(w.inbox.results[0]!.note, /^2件（.+）を追加しました$/);
    await w.until('ダウンロード中', () => w.queue().length === 2 && w.queue().every((i) => i.state === 'downloading'));
    const [notice] = w.notifications.filter((n) => n.id === 'inbox');
    assert.equal(notice?.title, '受け口に届いたリンク 1件');
    assert.match(notice!.message, /処理を開始しました$/);
  });
});

test('読めない共有は次の見回りでも試し、あきらめたら知らせる。処理は始めない', async () => {
  await withWorld({ files: [], settings: { inboxUrl: INBOX_URL } }, async (w) => {
    w.inbox.triesMax = 2;
    w.inbox.put('https://linkex.io/f/missing1');
    await w.tick();
    await w.until('1回目の返事', () => w.inbox.waiting[0]?.tries === 1);
    assert.equal(w.notifications.length, 0);
    await w.tick();
    await w.until('あきらめる', () => w.inbox.results.length === 1);
    assert.equal(w.inbox.results[0]!.ok, false);
    await w.until('通知', () => w.notifications.some((n) => n.id === 'inbox' && n.message.startsWith('追加できませんでした')));
    assert.notEqual(w.engine()?.paused, false);
  });
});

test('設定「追加したらすぐ開始」がオフなら、足すだけにする。同じ共有をもう一度送っても増えない', async () => {
  await withWorld({ files: [file('a')], settings: { inboxUrl: INBOX_URL, autoStartOnAdd: false } }, async (w) => {
    w.inbox.put(SHARE);
    await w.tick();
    await w.until('返事', () => w.inbox.results.length === 1);
    assert.match(w.inbox.results[0]!.note, /すでにあった 1件/);
    assert.equal(w.queue().length, 1);
    assert.equal(w.queue()[0]!.state, 'pending');
  });
});
