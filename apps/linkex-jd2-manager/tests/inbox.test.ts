// リンクの受け口から取ってくる決まり（2つの拡張機能で共通の packages/jd2-common/src/inbox.ts）のテスト
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { checkInboxUrl, createInboxCheck, pingInbox } from '../../../packages/jd2-common/src/inbox.ts';
import type { InboxOutcome } from '../../../packages/jd2-common/src/inbox.ts';
import { createFakeInbox } from './support/fake-inbox.ts';

const BASE = 'http://127.0.0.1:8750';

function world(add: (url: string) => Promise<InboxOutcome>) {
  const inbox = createFakeInbox();
  const w = {
    inbox,
    base: BASE,
    added: [] as string[],
    finished: [] as InboxOutcome[][],
  };
  const check = createInboxCheck({
    app: 'linkex',
    base: async () => w.base,
    add: async (url) => {
      w.added.push(url);
      return add(url);
    },
    finish: async (results) => void w.finished.push(results),
    fetchFn: inbox.fetch,
  });
  return { w, check };
}

test('届いたリンクを順に足して、1件ずつ返し、まとめて知らせる。何も無ければ知らせない', async () => {
  const { w, check } = world(async (url) => ({ ok: true, note: `${url} を追加` }));
  await check();
  assert.deepEqual(w.finished, []);
  w.inbox.put('a', 'b');
  await check();
  assert.deepEqual(w.added, ['a', 'b']);
  assert.deepEqual(w.finished, [
    [
      { ok: true, note: 'a を追加' },
      { ok: true, note: 'b を追加' },
    ],
  ]);
  assert.deepEqual(w.inbox.waiting, []);
});

test('接続先が空なら呼ばない。受け口が動いていなくても、断られても、例外にしない', async () => {
  const { w, check } = world(async () => ({ ok: true, note: '' }));
  w.inbox.put('a');
  w.base = '';
  await check();
  assert.equal(w.inbox.calls, 0);
  w.base = BASE;
  w.inbox.online = false;
  await check();
  assert.deepEqual([w.added, w.finished], [[], []]);
  assert.equal(await pingInbox(BASE, w.inbox.fetch), false);
  w.inbox.online = true;
  assert.equal(await pingInbox(BASE, w.inbox.fetch), true);
  assert.equal(await pingInbox(BASE, async () => new Response('だめ', { status: 403 })), false);
});

test('足せなければ次も試し、受け口がもう試さないと決めたときだけ知らせる', async () => {
  const { w, check } = world(async () => {
    throw new Error('Linkex につながりません');
  });
  w.inbox.put('a');
  w.inbox.triesMax = 2;
  await check();
  assert.deepEqual(w.finished, []);
  await check();
  assert.deepEqual(w.finished, [[{ ok: false, note: 'Linkex につながりません' }]]);
  assert.equal(w.added.length, 2);
});

test('何度試しても変わらない（giveUp）と返せば、受け口はもう待たせない', async () => {
  const { w, check } = world(async () => ({ ok: false, giveUp: true, note: '対応していません' }));
  w.inbox.put('a');
  await check();
  assert.deepEqual(w.inbox.waiting, []);
  assert.deepEqual(w.finished, [[{ ok: false, giveUp: true, note: '対応していません' }]]);
});

test('足せたのに受け口へ返せなかったら、次は足さずに返すだけにする', async () => {
  const { w, check } = world(async () => ({ ok: true, note: '追加' }));
  w.inbox.put('a');
  w.inbox.dropDone = true;
  await check();
  assert.equal(w.finished.length, 1);
  assert.equal(w.inbox.waiting.length, 1);
  w.inbox.dropDone = false;
  await check();
  assert.deepEqual([w.added, w.finished.length, w.inbox.waiting], [['a'], 1, []]);
});

test('前の分を足している間に呼ばれても、二重には足さない', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const { w, check } = world(async () => {
    await gate;
    return { ok: true, note: '' };
  });
  w.inbox.put('a');
  const first = check();
  await check();
  release();
  await first;
  assert.deepEqual(w.added, ['a']);
});

test('接続先は、この PC の中の http だけにできる。空なら受け取らない', () => {
  assert.deepEqual(checkInboxUrl('  '), { ok: true, url: '' });
  assert.deepEqual(checkInboxUrl('127.0.0.1:8750/'), { ok: true, url: BASE });
  assert.deepEqual(checkInboxUrl('http://localhost:9000'), { ok: true, url: 'http://localhost:9000' });
  for (const bad of ['https://127.0.0.1:8750', 'http://pc:8750', `${BASE}/add`, `${BASE}?a`, 'http://a:b@127.0.0.1', 'http://']) {
    assert.equal(checkInboxUrl(bad).ok, false, bad);
  }
});
