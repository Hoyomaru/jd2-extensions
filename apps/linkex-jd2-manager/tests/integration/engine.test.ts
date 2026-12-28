import assert from 'node:assert/strict';
import { test } from 'vitest';
import { tooMany } from '../support/fake-linkex.ts';
import { CDN_HOST, file, withWorld } from '../support/world.ts';
import type { World } from '../support/world.ts';

const MINUTE = 60_000;
const states = (w: World) => w.queue().map((i) => i.state);
const allIn = (w: World, state: string) => states(w).every((s) => s === state);
/** 保存してから取る設定 */
const VIA_STORAGE = { directDownload: false };
/** 保存前からある、利用者のファイル（共有のファイルと同じ名前） */
const ownFile = (id: string) => ({ ...file(id), id: `own-${id}` });

// ---------- ふつうの流れ ----------

test('保存せずに取る：URL を出して JD2 に渡し、完了を見届けて全部終わる', async () => {
  await withWorld({ files: [file('a'), file('b')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('2件ともダウンロード中', () => allIn(w, 'downloading'));
    assert.deepEqual(w.jd.handed.map((h) => h.name).sort(), ['a.mp4', 'b.mp4']);
    assert.equal(w.jd.downloads[0].dir, 'C:\\Downloads\\共有');
    assert.equal(w.linkex.count('copyFromShare'), 0);

    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.deepEqual(states(w), ['done', 'done']);
    assert.deepEqual(w.hashes().sort(), [file('a').hash, file('b').hash]);
    assert.ok(w.notifications.some((n) => n.id === 'finished'));
  });
});

test('保存してから取る：JD2 に渡したらコピーを完全削除し、保存前からあるファイルは消さない', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const me = w.linkex.addAccount('u1', 'A');
    me.files.push(ownFile('a'));
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    assert.equal(w.linkex.count('copyFromShare'), 1);
    assert.deepEqual(
      me.files.map((f) => f.id),
      ['own-a'],
    );
    assert.equal(me.trash.length, 0);
    assert.equal(w.jd.handed.length, 1);
  });
});

// ---------- アカウントの切り替え ----------

test('転送量が尽きたら別のアカウントに切り替え、残りをそのアカウントで取る', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A', { used: 100, total: 100 });
    w.linkex.addAccount('u2', 'B');
    await w.send({ type: 'queue.start' });
    // 片付ける件がないので、次の周回（最長10秒後）を待たずに切り替える
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 5_000);
    assert.equal(w.linkex.currentUid, 'u2');
    assert.deepEqual(
      w.linkex.calls.filter((c) => c.name === 'shareFileGet').map((c) => c.uid),
      ['u2'],
    );
    assert.equal(w.item('a').attempts, 0);
    await w.advance(1_000); // 処理ログは少しためてから書く
    assert.ok(w.log().some((m) => m.includes('A から B に切り替えました')));
  });
});

test('コピーを持ったまま転送量が尽きたら、コピーを消してから切り替え、新しいアカウントで保存し直す', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const a = w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    // 保存した後、URL を出すところで尽きる
    w.linkex.override = (call) => {
      if (call.name === 'fileGet' && call.uid === 'u1') a.usedTraffic = a.totalTraffic;
      return null;
    };
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    assert.equal(w.linkex.currentUid, 'u2');
    assert.deepEqual(
      w.linkex.calls.filter((c) => c.name === 'copyFromShare').map((c) => c.uid),
      ['u1', 'u2'],
    );
    assert.deepEqual([a.files, a.trash, b.files, b.trash], [[], [], [], []]);
    assert.equal(w.item('a').attempts, 0);
    assert.equal(w.jd.handed.length, 1);
  });
});

test('切り替え先がなければ、件を失敗にせずに待ち、転送量が戻ったら続ける', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    const a = w.linkex.addAccount('u1', 'A', { used: 100, total: 100 });
    await w.send({ type: 'queue.start' });
    await w.until('上限待ちの表示', () => w.engine().message.startsWith('転送量の上限に達した'));
    await w.advance(2 * MINUTE);
    assert.deepEqual([w.item('a').state, w.item('a').attempts], ['pending', 0]);
    assert.equal(w.jd.handed.length, 0);

    a.usedTraffic = 0;
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 6 * MINUTE);
  });
});

// ---------- 渡している最中の停止（handing） ----------

test('JD2 に渡した直後に Service Worker が止まっても、拾い直して二重に渡さない', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.hold('linkgrabberv2/moveToDownloadlist');
    await w.send({ type: 'queue.start' });
    await w.until('JD2 の一覧に入る', () => w.jd.downloads.length === 1);
    assert.deepEqual([w.item('a').state, Boolean(w.item('a').handing), w.item('a').jdId], ['pending', true, undefined]);

    await w.restart();
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    assert.equal(w.jd.handed.length, 1);
    assert.equal(w.linkex.count('shareFileGet'), 1);
    assert.equal(w.item('a').jdId, String(w.jd.downloads[0].uuid));
    assert.equal(w.item('a').handing, undefined);
  });
});

test('一覧へ移す前に止まったら、リンクグラバーの残りを片付けてから渡し直す', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    const release = w.hold('linkgrabberv2/renameLink');
    await w.send({ type: 'queue.start' });
    await w.until('リンクグラバーに入る', () => w.jd.grabbed[0]?.name === 'a.mp4');
    const left = w.jd.grabbed[0].uuid;

    await w.restart();
    release();
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    assert.equal(w.jd.handed.length, 1);
    assert.equal(w.jd.grabbed.length, 0);
    assert.notEqual(w.jd.downloads[0].uuid, left);
  });
});

test('保存してから取る件が渡した直後に止まっても、拾い直した後でコピーを消す', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const me = w.linkex.addAccount('u1', 'A');
    w.hold('linkgrabberv2/moveToDownloadlist');
    await w.send({ type: 'queue.start' });
    await w.until('JD2 の一覧に入る', () => w.jd.downloads.length === 1);
    assert.equal(me.files.length, 1);

    await w.restart();
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    assert.deepEqual([me.files, me.trash], [[], []]);
    assert.equal(w.jd.handed.length, 1);
    assert.equal(w.linkex.count('copyFromShare'), 1);
  });
});

// ---------- 段階の途中で外から戻される（resetAt） ----------

test('保存を待っている間に Web版で切り替えられたら、古い保存の続きはせず、新しいアカウントで取り直す', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const a = w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    b.files.push(ownFile('a'));
    w.linkex.copyMs = 3 * MINUTE;
    await w.send({ type: 'queue.start' });
    await w.until('保存を頼んだ', () => w.linkex.count('copyFromShare') === 1);
    const firstCopyAt = w.item('a').copyStartedAt;

    w.linkex.currentUid = 'u2';
    await w.until('切り替えの片付けで戻される', () => w.item('a').resetAt !== undefined, 3 * MINUTE);
    w.linkex.copyMs = 1_000;
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 10 * MINUTE);

    assert.equal(w.item('a').attempts, 0);
    assert.equal(w.jd.handed.length, 1);
    assert.ok(w.jd.handed[0].url.includes('/u2/'));
    assert.notEqual(w.item('a').copyStartedAt, firstCopyAt);
    // 利用者のファイルは、名前が同じでも消さない。前のアカウントのファイルにも触らない
    assert.deepEqual(
      b.files.map((f) => f.id),
      ['own-a'],
    );
    assert.equal(w.linkex.calls.filter((c) => c.name === 'deleteForever' && c.uid === 'u1').length, 0);
    assert.ok(a.files.length <= 1);
  });
});

test('JD2 に渡している間に切り替えの片付けで戻されても、渡した分をそのまま見届けて二重に渡さない', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    const release = w.hold('linkgrabberv2/moveToDownloadlist');
    await w.send({ type: 'queue.start' });
    await w.until('JD2 の一覧に入る', () => w.jd.downloads.length === 1);

    w.linkex.currentUid = 'u2';
    await w.until('切り替えの片付けで戻される', () => w.item('a').resetAt !== undefined, 3 * MINUTE);
    assert.equal(w.item('a').state, 'pending');
    release();
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    await w.advance(10_000);

    assert.equal(w.jd.handed.length, 1);
    assert.equal(w.item('a').jdId, String(w.jd.downloads[0].uuid));
    assert.equal(w.linkex.calls.filter((c) => c.uid === 'u2' && c.name === 'copyFromShare').length, 0);
    assert.deepEqual(b.files, []);
    assert.match(w.item('a').note ?? '', /切り替えと重なりました/);
  });
});

test('JD2 に渡す直前（中身の種類を調べている間）に戻されたら、古い URL は渡さず、新しいアカウントで取り直す', async () => {
  await withWorld({ files: [{ ...file('a'), name: 'a' }], settings: VIA_STORAGE }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.addAccount('u2', 'B');
    const release = w.hold(CDN_HOST);
    await w.send({ type: 'queue.start' });
    await w.until('URL が出る', () => w.linkex.count('fileGet') === 1);

    w.linkex.currentUid = 'u2';
    await w.until('切り替えの片付けで戻される', () => w.item('a').resetAt !== undefined, 3 * MINUTE);
    release();
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 2 * MINUTE);
    assert.equal(w.jd.handed.length, 1);
    assert.ok(w.jd.handed[0].url.includes('/u2/'));
    // 名前に拡張子が無いので、中身から付ける
    assert.equal(w.jd.handed[0].name, 'a.mp4');
  });
});

test('保存の直前に Web版で切り替えられたら、切り替え先には保存せず、新しいアカウントで取り直す', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const a = w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    b.files.push(ownFile('a'));
    // 保存前の一覧を A で返した直後に切り替わる（保存を頼むのはこの後）
    w.linkex.override = (call) => {
      if (call.name === 'myFiles' && call.uid === 'u1') w.linkex.currentUid = 'u2';
      return null;
    };
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 10 * MINUTE);

    assert.equal(w.linkex.count('copyFromShare'), 1);
    assert.deepEqual(
      b.files.map((f) => f.id),
      ['own-a'],
    );
    assert.deepEqual([a.files, a.trash, b.trash], [[], [], []]);
    assert.equal(w.item('a').attempts, 0);
    assert.equal(w.jd.handed.length, 1);
    assert.ok(w.jd.handed[0].url.includes('/u2/'));
  });
});

test('保存が 429 で断られて待っている間に切り替えられたら、頼み直しを切り替え先に送らない', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const a = w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    b.files.push(ownFile('a'));
    w.linkex.override = (call) => {
      if (call.name !== 'copyFromShare' || call.uid !== 'u1') return null;
      w.linkex.currentUid = 'u2';
      return tooMany();
    };
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 10 * MINUTE);

    assert.deepEqual(
      w.linkex.calls.filter((c) => c.name === 'copyFromShare').map((c) => c.uid),
      ['u1', 'u2'],
    );
    assert.deepEqual([a.files, a.trash, b.files.map((f) => f.id), b.trash], [[], [], ['own-a'], []]);
    assert.equal(w.item('a').attempts, 0);
    assert.equal(w.jd.handed.length, 1);
  });
});

test('保存を頼んだ直後に切り替えられたら、切り替え先の同じ名前のファイルをコピーと取り違えない', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const a = w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    b.files.push(ownFile('a'));
    await w.send({ type: 'queue.start' });
    await w.until('保存を頼んだ', () => w.linkex.count('copyFromShare') === 1);
    w.linkex.currentUid = 'u2';
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 10 * MINUTE);

    assert.deepEqual([b.files.map((f) => f.id), b.trash], [['own-a'], []]);
    assert.ok(w.jd.handed[0].url.includes('/u2/'));
    assert.equal(w.jd.handed.length, 1);
    assert.equal(w.item('a').attempts, 0);
    // 切り替わる前に頼んだ保存は、前のアカウントに残る（切り替え先からは消せない）
    assert.equal(a.files.length, 1);
  });
});

test('保存が終わってコピーを探す直前に切り替えられても、切り替え先のファイルをコピーと取り違えない', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    b.files.push(ownFile('a'));
    w.linkex.copyMs = 0;
    // 「保存が終わった」と A で返した直後に切り替わる（一覧を見るのはこの後）
    w.linkex.override = (call) => {
      if (call.name === 'task' && call.uid === 'u1') w.linkex.currentUid = 'u2';
      return null;
    };
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 10 * MINUTE);

    assert.deepEqual([b.files.map((f) => f.id), b.trash], [['own-a'], []]);
    // 切り替え先の一覧を見るのは、取り直しの保存前と保存後の2回だけ（前の保存のコピー探しには使わない）
    assert.equal(w.linkex.calls.filter((c) => c.name === 'myFiles' && c.uid === 'u2').length, 2);
    assert.equal(w.jd.handed.length, 1);
    assert.equal(w.item('a').attempts, 0);
  });
});

test('コピーを消す直前に切り替えられたら、消しに行かずに JD2 の見届けへ進む', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.addAccount('u2', 'B');
    const release = w.hold('linkgrabberv2/moveToDownloadlist');
    await w.send({ type: 'queue.start' });
    await w.until('JD2 の一覧に入る', () => w.jd.downloads.length === 1);
    w.linkex.currentUid = 'u2';
    release();
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));

    assert.equal(w.linkex.count('moveToTrash') + w.linkex.count('deleteForever'), 0);
    assert.equal(w.jd.handed.length, 1);
    assert.match(w.item('a').note ?? '', /前のアカウントのストレージに残っています/);
  });
});

test('切り替わった後に新しいアカウントで保存を始めた件は、切り替えの片付けで外さない', async () => {
  const settings = { ...VIA_STORAGE, maxDownloads: 1, prefetchItems: 0 };
  await withWorld({ files: [file('a'), file('b')], settings }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    await w.send({ type: 'queue.start' });
    await w.until('1件目がダウンロード中', () => w.item('a').state === 'downloading');
    // 画面が一覧を読み直して、指示役の見回り（1分ごと）より先に切り替わりを覚える
    w.linkex.currentUid = 'u2';
    await w.send({ type: 'accounts.list' });
    w.linkex.copyMs = 90_000;
    w.jd.finishAll();
    await w.until('2件目の保存を頼んだ', () => w.linkex.count('copyFromShare', 'b') === 1, 30_000);
    await w.until('2件目がダウンロード中', () => w.item('b').state === 'downloading', 10 * MINUTE);

    assert.equal(w.linkex.count('copyFromShare', 'b'), 1);
    assert.deepEqual([b.files, b.trash], [[], []]);
  });
});

test('今のアカウントが分からない間は保存せずに待ち、分かったら、そのアカウントで取る', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const a = w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    b.files.push(ownFile('a'));
    w.linkex.copyMs = 0;
    w.linkex.hideAccounts = true;
    // 保存が終わった直後に切り替わり、アカウントも読めるようになる（分からないまま保存すると、ここで取り違える）
    w.linkex.override = (call) => {
      if (call.name === 'task' && call.uid === 'u1') {
        w.linkex.currentUid = 'u2';
        w.linkex.hideAccounts = false;
      }
      return null;
    };
    await w.send({ type: 'queue.start' });
    await w.advance(MINUTE);
    assert.equal(w.linkex.count('copyFromShare') + w.linkex.count('deleteForever'), 0);
    assert.match(w.item('a').note ?? '', /アカウントの確認待ち/);
    // 待っている間のログは1回だけ
    assert.equal(w.log().filter((m) => m.includes('アカウントが分からないため')).length, 1);

    w.linkex.currentUid = 'u2';
    w.linkex.hideAccounts = false;
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 5 * MINUTE);
    assert.deepEqual([a.files, a.trash], [[], []]);
    assert.deepEqual([b.files.map((f) => f.id), b.trash], [['own-a'], []]);
    assert.equal(w.item('a').attempts, 0);
  });
});

test('アカウントが分からないまま10分続いたら、件の失敗に数える（いつまでも待たない）', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.hideAccounts = true;
    await w.send({ type: 'queue.start' });
    await w.until('失敗に数える', () => w.item('a').attempts === 1, 12 * MINUTE);
    assert.match(w.item('a').error ?? '', /アカウントが分からないため/);
    assert.equal(w.linkex.count('copyFromShare'), 0);
  });
});

test('アカウントが分からない理由がログイン切れなら、待たずに全体を止めて知らせる', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.hideAccounts = true;
    w.linkex.override = () => ({ status: 401, headers: {}, body: { code: 401, message: 'unauthorized' } });
    await w.send({ type: 'queue.start' });
    await w.until('止まる', () => w.engine().status === 'stopped');
    assert.match(w.engine().message, /ログインが切れています/);
  });
});

test('保存した後にアカウントが分からなくなったら、コピーを探さず・消さずに待ち、分かったら続ける', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const me = w.linkex.addAccount('u1', 'A');
    me.files.push(ownFile('a'));
    w.linkex.copyMs = 10_000;
    await w.send({ type: 'queue.start' });
    await w.until('保存を頼んだ', () => w.linkex.count('copyFromShare') === 1);

    w.linkex.hideAccounts = true;
    const listed = w.linkex.count('myFiles');
    await w.restart();
    await w.advance(30_000);
    assert.equal(w.item('a').state, 'copying');
    assert.equal(w.linkex.count('myFiles'), listed);

    w.linkex.hideAccounts = false;
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 5 * MINUTE);
    assert.equal(w.linkex.count('copyFromShare'), 1);
    assert.deepEqual([me.files.map((f) => f.id), me.trash], [['own-a'], []]);
  });
});

// ---------- 自分のファイルの一覧が取れない ----------

/** 一覧だけを、理由の文なしのエラーにする */
const brokenList = { status: 400, headers: {}, body: { code: 1234, message: '' } };

test('一覧が取れない間は件の失敗に数えずに待ち、取れたら続ける', async () => {
  await withWorld({ files: [file('a'), file('b')], settings: VIA_STORAGE }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.override = (call) => (call.name === 'myFiles' ? brokenList : null);
    await w.send({ type: 'queue.start' });
    await w.advance(MINUTE);
    assert.deepEqual(
      w.queue().map((i) => [i.state, i.attempts]),
      [
        ['pending', 0],
        ['pending', 0],
      ],
    );
    assert.ok(w.log().some((m) => m.includes('理由の文なし（HTTP 400・code 1234）')));

    w.linkex.override = null;
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
  });
});

test('一覧が2分以上取れなければ、件を失敗にせず全体を止めて知らせる', async () => {
  await withWorld({ files: [file('a'), file('b')], settings: VIA_STORAGE }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.override = (call) => (call.name === 'myFiles' ? brokenList : null);
    await w.send({ type: 'queue.start' });
    await w.until('止まる', () => w.engine().status === 'stopped', 4 * MINUTE);
    assert.match(w.engine().message, /一覧を2分以上取れません.*HTTP 400/);
    await w.until('止まった知らせが出る', () => w.notifications.some((n) => n.id === 'stopped'));
    assert.deepEqual(
      w.queue().map((i) => i.attempts),
      [0, 0],
    );
  });
});

// ---------- 速度制限（429） ----------

test('429 は Retry-After の秒数だけ待って呼び直し、件の失敗に数えない', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.override = (call) => (call.name === 'shareFileGet' && w.linkex.count('shareFileGet') === 1 ? tooMany(30) : null);
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 2 * MINUTE);
    const [first, second] = w.linkex.calls.filter((c) => c.name === 'shareFileGet').map((c) => c.at);
    assert.ok(second - first >= 30_000 && second - first < 32_000, `待った時間: ${second - first}ms`);
    assert.equal(w.linkex.count('shareFileGet'), 2);
    assert.equal(w.item('a').attempts, 0);
  });
});

test('保存（file/copy）が 429 で断られたら、15秒待って頼み直し、コピーは1つだけできる', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const me = w.linkex.addAccount('u1', 'A');
    w.linkex.override = (call) => (call.name === 'copyFromShare' && w.linkex.count('copyFromShare') === 1 ? tooMany() : null);
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 2 * MINUTE);
    const [first, second] = w.linkex.calls.filter((c) => c.name === 'copyFromShare').map((c) => c.at);
    assert.ok(second - first >= 15_000 && second - first < 17_000, `待った時間: ${second - first}ms`);
    assert.deepEqual([me.files, me.trash], [[], []]);
    assert.equal(w.jd.handed.length, 1);
    assert.equal(w.item('a').attempts, 0);
  });
});

test('429 が10分以上続いたら、件を失敗にせずに全体を止めて知らせる', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    w.linkex.override = () => tooMany();
    await w.send({ type: 'queue.start' });
    await w.until('止まる', () => w.engine().status === 'stopped', 20 * MINUTE);
    assert.match(w.engine().message, /Linkexが10分以上応答しません/);
    assert.deepEqual([w.item('a').state, w.item('a').attempts], ['pending', 0]);
    assert.ok(w.notifications.some((n) => n.id === 'stopped'));
  });
});

// ---------- Service Worker の再起動 ----------

test('ダウンロード中に再起動しても、渡し直さずに見届けを続ける', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    await w.restart();
    await w.advance(10_000);
    assert.equal(w.item('a').state, 'downloading');
    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.equal(w.item('a').state, 'done');
    assert.equal(w.jd.handed.length, 1);
  });
});

test('保存を待っている間に再起動したら、できたコピーを探して続ける（保存し直さない）', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const me = w.linkex.addAccount('u1', 'A');
    me.files.push(ownFile('a'));
    w.linkex.copyMs = 20_000;
    await w.send({ type: 'queue.start' });
    await w.until('保存を頼んだ', () => w.linkex.count('copyFromShare') === 1);
    assert.equal(w.item('a').state, 'copying');

    await w.restart(5_000);
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 2 * MINUTE);
    assert.equal(w.linkex.count('copyFromShare'), 1);
    assert.deepEqual(
      me.files.map((f) => f.id),
      ['own-a'],
    );
  });
});

test('止まっている間にアカウントが変わっていたら、前のアカウントのコピーは探さず・消さずに取り直す', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const a = w.linkex.addAccount('u1', 'A');
    const b = w.linkex.addAccount('u2', 'B');
    b.files.push(ownFile('a'));
    w.linkex.copyMs = 10_000;
    await w.send({ type: 'queue.start' });
    await w.until('保存を頼んだ', () => w.linkex.count('copyFromShare') === 1);

    w.linkex.currentUid = 'u2';
    await w.restart();
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 2 * MINUTE);
    assert.deepEqual(
      b.files.map((f) => f.id),
      ['own-a'],
    );
    assert.equal(w.linkex.calls.filter((c) => c.name === 'deleteForever' && c.uid === 'u1').length, 0);
    assert.ok(a.files.length <= 1);
    assert.equal(w.item('a').attempts, 0);
  });
});

test('一時停止中に再起動しても、勝手に始めない', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.restart();
    await w.advance(5_000);
    assert.equal(w.item('a').state, 'pending');
    assert.equal(w.linkex.calls.length, 0);
    assert.equal(w.jd.handed.length, 0);
  });
});

// ---------- 開始・一時停止のやり直し ----------

test('動いている最中に「開始」しても始め直さず、転送量の上限待ちも、JD2 の一時的な不調も、そのまま続ける', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A', { used: 100, total: 100 });
    await w.send({ type: 'queue.start' });
    await w.until('上限待ち', () => w.engine().status === 'waiting');
    const checks = w.linkex.count('traffic');
    await w.send({ type: 'queue.start' });
    await w.advance(5_000);
    assert.equal(w.linkex.count('traffic'), checks);
    assert.equal(w.log().filter((m) => m === '処理を開始しました').length, 1);

    // JD2 につながらなくても、動いている処理は止めない
    w.jd.online = false;
    await w.send({ type: 'queue.start' });
    assert.equal(w.engine().paused, false);
  });
});

test('空きを待っている担当がいるまま一時停止して、すぐ開始しても、続きを進める', async () => {
  const settings = { ...VIA_STORAGE, maxDownloads: 1, prefetchItems: 2 };
  await withWorld({ files: [file('a'), file('b')], settings }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('b は空き待ち', () => states(w).includes('downloading') && states(w).includes('copied'));
    await w.send({ type: 'queue.pause' });
    await w.send({ type: 'queue.start' });
    w.jd.finishAll();
    await w.until('もう1件も渡す', () => w.jd.handed.length === 2);
    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    assert.ok(allIn(w, 'done'));
  });
});

test('自分のファイルの一覧が思っていない形で返ったら、保存に進まずに待つ', async () => {
  await withWorld({ files: [file('a')], settings: VIA_STORAGE }, async (w) => {
    const me = w.linkex.addAccount('u1', 'A');
    me.files.push(ownFile('a'));
    let broken = true;
    w.linkex.override = (call) =>
      broken && call.name === 'myFiles' ? { status: 200, headers: {}, body: { code: 0, message: 'ok', data: {} } } : null;
    await w.send({ type: 'queue.start' });
    await w.advance(20_000);
    assert.equal(w.linkex.count('copyFromShare'), 0);
    assert.equal(w.item('a').attempts, 0);
    assert.ok(w.log().some((m) => m.includes('思っていない形')));

    broken = false;
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    assert.deepEqual(
      me.files.map((f) => f.id),
      ['own-a'],
    );
  });
});

// ---------- 見張りからの自動の開始 ----------

test('JD2 が起動していない間に見張りの新着が来たら、JD2 につながったときに始める', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');

    await w.send({ type: 'watch.add', text: 'https://linkex.io/f/share1', mode: 'start' });
    w.linkex.shares.get('share1')!.files.push(file('b'));
    w.jd.online = false;
    await w.send({ type: 'watch.check' });
    await w.until('止まる', () => w.engine().status === 'stopped');
    assert.match(w.engine().message, /自動で開始します/);

    w.jd.online = true;
    await w.tick();
    await w.until('新着を渡す', () => w.item('b').state === 'downloading');
  });
});

// ---------- 止まっている間・処理ログ ----------

test('一時停止したまま5分使わなければ裏のページを閉じ、「開始」したら開き直して続ける', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A', { used: 100, total: 100 });
    await w.send({ type: 'queue.start' });
    await w.until('上限待ち', () => w.engine().status === 'waiting');
    assert.equal(w.frameOpen(), true);
    await w.send({ type: 'queue.pause' });
    await w.tick();
    assert.equal(w.frameOpen(), true);
    await w.advance(5 * MINUTE);
    await w.tick();
    await w.advance(1_000);
    assert.equal(w.frameOpen(), false);

    w.linkex.current().usedTraffic = 0;
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'), 6 * MINUTE);
  });
});

test('処理ログのふつうの記録は、まとめて書く。順番は変わらない', async () => {
  const files = Array.from({ length: 16 }, (_, i) => file(`f${i}`));
  await withWorld({ files, settings: { maxDownloads: 16, parallelItems: 6 } }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    const before = w.writes('events');
    await w.send({ type: 'queue.start' });
    await w.until('全部渡す', () => allIn(w, 'downloading'));
    await w.advance(1_000);
    const handed = w.log().filter((m) => m.startsWith('JD2へ渡しました'));
    assert.equal(handed.length, 16);
    assert.ok(w.writes('events') - before <= 12, `書いた回数: ${w.writes('events') - before}`);
    assert.equal(w.log()[0], '処理を開始しました');
  });
});

// ---------- 終わった共有を外す ----------

test('設定がオンなら、全部終わった共有を一覧から外す。知らせの件数とダウンロード済みの記録は残る', async () => {
  await withWorld({ files: [file('a'), file('b')], settings: { autoClearShares: true } }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('2件ともダウンロード中', () => allIn(w, 'downloading'));
    w.jd.finish(w.jd.downloads[0]);
    await w.until('1件終わる', () => states(w).includes('done'));
    await w.advance(5_000);
    assert.equal(w.queue().length, 2);
    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    await w.until('一覧から外れる', () => w.queue().length === 0);
    assert.equal(w.hashes().length, 2);
    assert.match(w.notifications.find((n) => n.id === 'finished')?.message ?? '', /完了 2件/);
  });
});

test('失敗が残っている共有と、見張っている共有は、設定がオンでも外さない', async () => {
  await withWorld({ files: [file('a')], settings: { autoClearShares: true } }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'watch.add', text: 'https://linkex.io/f/share1', mode: 'add' });
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => allIn(w, 'downloading'));
    w.jd.finishAll();
    await w.until('全部終わる', () => w.engine().status === 'finished');
    await w.advance(5_000);
    assert.deepEqual(states(w), ['done']);
  });
});
