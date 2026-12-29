import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  LOOP_BUSY_MS,
  LOOP_IDLE_MS,
  LOOP_WATCH_MS,
  loopWaitMs,
  adoptHanded,
  EXTRA_SMALL,
  findOwnCopy,
  handedBytes,
  handedToJd,
  hasJdRoom,
  mayHandExtra,
  nextRefreshMs,
  pickLeftovers,
  pickStarts,
  REFRESH_MAX_MS,
  REFRESH_MIN_MS,
  requeueBeforeSwitch,
  resetAfterSwitch,
  setSharePriority,
  stateAfterDelete,
  type PickContext,
} from '../src/shared/scheduler.ts';
import { HELD_NOTE, type QueueItem } from '../src/shared/queue.ts';

const MB = 1024 ** 2;
const GB = 1024 ** 3;

let seq = 0;
function item(patch: Partial<QueueItem> = {}): QueueItem {
  seq++;
  return {
    id: `id${seq}`,
    shareToken: 't',
    shareName: 's',
    sourceFileId: `f${seq}`,
    name: `file${seq}.mp4`,
    size: 100,
    relDir: 's',
    outName: `file${seq}.mp4`,
    hash: null,
    state: 'pending',
    attempts: 0,
    addedAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

const ctx = (patch: Partial<PickContext> = {}): PickContext => ({
  running: new Set(),
  parallel: 3,
  budgetBytes: 5 * GB,
  maxDownloads: 5,
  allowNew: true,
  ...patch,
});

test('待ちの件を、同時に処理する数までキューの順に始める', () => {
  const items = [item(), item(), item(), item()];
  assert.deepEqual(pickStarts(items, ctx()), [items[0].id, items[1].id, items[2].id]);
});

test('同時に処理する数が1なら、1件ずつ進める', () => {
  const items = [item(), item()];
  assert.deepEqual(pickStarts(items, ctx({ parallel: 1 })), [items[0].id]);
});

test('すでに動いている件の分だけ、新しく始める数を減らす', () => {
  const busy = item({ state: 'copying' });
  const items = [busy, item(), item(), item()];
  assert.deepEqual(pickStarts(items, ctx({ running: new Set([busy.id]) })), [items[1].id, items[2].id]);
});

test('保存の途中で担当がいない件（再開後など）は、制限に関係なく先に再開する', () => {
  const a = item({ state: 'copying' });
  const b = item({ state: 'deleting' });
  const items = [item(), a, b];
  assert.deepEqual(pickStarts(items, ctx({ parallel: 1, allowNew: false })), [a.id, b.id]);
});

test('保存中の件と同じ名前のファイルは同時に始めず、別の名前の件を先に進める', () => {
  const busy = item({ state: 'copying', name: 'cover.jpg' });
  const same = item({ name: 'cover.jpg' });
  const other = item({ name: 'other.jpg' });
  const items = [busy, same, other];
  assert.deepEqual(pickStarts(items, ctx({ running: new Set([busy.id]) })), [other.id]);
});

test('同時に始める件どうしでも、同じ名前は1件だけにする', () => {
  const a = item({ name: 'cover.jpg' });
  const b = item({ name: 'cover.jpg' });
  const c = item({ name: 'x.jpg' });
  assert.deepEqual(pickStarts([a, b, c], ctx()), [a.id, c.id]);
});

test('保存中の合計が容量の枠を超えるなら、次の件を始めない', () => {
  const busy = item({ state: 'copying', size: 3 * GB });
  const big = item({ size: 3 * GB });
  const small = item({ size: 1 * GB });
  const items = [busy, big, small];
  // 順番を飛ばして小さい件を先にすると、大きい件がいつまでも始まらないので待つ
  assert.deepEqual(pickStarts(items, ctx({ running: new Set([busy.id]) })), []);
});

test('枠ちょうどまでは始める', () => {
  const a = item({ size: 2 * GB });
  const b = item({ size: 3 * GB });
  assert.deepEqual(pickStarts([a, b], ctx()), [a.id, b.id]);
});

test('枠より大きいファイルでも、ほかに保存中の件がなければ1件だけで始める', () => {
  const big = item({ size: 6 * GB });
  const next = item({ size: 1 });
  assert.deepEqual(pickStarts([big, next], ctx()), [big.id]);
});

test('サイズが分からない件は、ほかに何もないときに1件だけで始める', () => {
  const unknown = item({ size: null });
  const next = item();
  assert.deepEqual(pickStarts([unknown, next], ctx()), [unknown.id]);
});

test('サイズが分からない件を保存中なら、新しい件を始めない', () => {
  const busy = item({ state: 'copied', size: null });
  assert.deepEqual(pickStarts([busy, item()], ctx({ running: new Set([busy.id]) })), []);
});

test('サイズが分からない件は、ほかに保存中の件があれば始めない', () => {
  const busy = item({ state: 'copying' });
  const unknown = item({ size: null });
  assert.deepEqual(pickStarts([busy, unknown], ctx({ running: new Set([busy.id]) })), []);
});

test('ダウンロード中と保存中の合計が同時ダウンロード数に達したら、新しい件を始めない', () => {
  const items = [item({ state: 'downloading' }), item({ state: 'downloading' }), item(), item(), item()];
  assert.deepEqual(pickStarts(items, ctx({ maxDownloads: 3 })), [items[2].id]);
});

test('新しく始めてよくないとき（容量の空き待ちなど）は、待ちの件を始めない', () => {
  assert.deepEqual(pickStarts([item(), item()], ctx({ allowNew: false })), []);
});

test('担当が付いたばかりで、まだ待ちの状態の件も保存中として数える（同じ名前を始めない）', () => {
  const starting = item({ name: 'cover.jpg' });
  const same = item({ name: 'cover.jpg' });
  assert.deepEqual(pickStarts([starting, same], ctx({ running: new Set([starting.id]) })), []);
});

test('担当が付いたばかりで、まだ待ちの状態の件のサイズも容量の枠に数える', () => {
  const starting = item({ size: 4 * GB });
  const next = item({ size: 2 * GB });
  assert.deepEqual(pickStarts([starting, next], ctx({ running: new Set([starting.id]) })), []);
});

test('再試行待ちの件も、待ちの件と同じように始める', () => {
  const r = item({ state: 'retry' });
  assert.deepEqual(pickStarts([item({ state: 'done' }), r], ctx()), [r.id]);
});

// ---------- 自分が作ったコピーの見分け ----------

const file = (id: string, name: string, size: number, createdAt = 0) => ({ id, name, size, createdAt });

test('名前とサイズが同じ新しいファイルを、自分のコピーとみなす', () => {
  const target = item({ name: 'a.mp4', size: 100 });
  const found = findOwnCopy([file('x', 'b.mp4', 100), file('y', 'a.mp4', 100)], target, new Set());
  assert.equal(found?.id, 'y');
});

test('ほかの件のコピーとして決まったファイルは選ばない', () => {
  const target = item({ name: 'a.mp4', size: 100 });
  const found = findOwnCopy([file('x', 'a.mp4', 100)], target, new Set(['x']));
  assert.equal(found, undefined);
});

test('サイズが合うものがなくても、同じ名前の新しいファイルが1つだけならそれを使う', () => {
  const target = item({ name: 'a.mp4', size: 100 });
  assert.equal(findOwnCopy([file('x', 'a.mp4', 999)], target, new Set())?.id, 'x');
});

test('サイズが合わない同じ名前のファイルが2つ以上あれば、どれか決められないので選ばない', () => {
  const target = item({ name: 'a.mp4', size: 100 });
  assert.equal(findOwnCopy([file('x', 'a.mp4', 1), file('y', 'a.mp4', 2)], target, new Set()), undefined);
});

test('サイズの合うものが複数あれば、いちばん新しく作られたものを選ぶ', () => {
  const target = item({ name: 'a.mp4', size: 100 });
  const found = findOwnCopy([file('old', 'a.mp4', 100, 1), file('new', 'a.mp4', 100, 2)], target, new Set());
  assert.equal(found?.id, 'new');
});

test('先読みの数だけ、JD2に渡しておく数を超えて保存を始める', () => {
  const items = [item({ state: 'downloading' }), item({ state: 'downloading' }), item(), item(), item()];
  assert.deepEqual(pickStarts(items, ctx({ maxDownloads: 2 })), []);
  assert.deepEqual(pickStarts(items, ctx({ maxDownloads: 2, prefetch: 1 })), [items[2].id]);
  assert.deepEqual(pickStarts(items, ctx({ maxDownloads: 2, prefetch: 2 })), [items[2].id, items[3].id]);
});

test('JD2に渡し済みの数には、渡した後の削除中の件と渡している最中の件を数える', () => {
  const items = [
    item({ state: 'downloading' }),
    item({ state: 'deleting', jdId: '1' }),
    item({ state: 'deleting' }),
    item({ state: 'copied' }),
  ];
  assert.equal(handedToJd(items, 0), 2);
  assert.equal(handedToJd(items, 1), 3);
});

test('JD2 で無効・スキップにされた件は、JD2に渡しておく数に数えない', () => {
  const held = () => item({ state: 'downloading', note: HELD_NOTE });
  const items = [held(), held(), item({ state: 'downloading' }), item(), item()];
  assert.equal(handedToJd(items, 0), 1);
  assert.deepEqual(pickStarts(items, ctx({ maxDownloads: 2 })), [items[3].id]);
});

test('片付けの対象は、フォルダとキューの件のコピーを除いたファイル', () => {
  const files = [
    { id: 'a', type: 'file' },
    { id: 'b', type: 'folder' },
    { id: 'c', type: 'file' },
  ];
  const got = pickLeftovers(files, new Set(['c']), (f) => f.type === 'folder');
  assert.deepEqual(
    got.map((f) => f.id),
    ['a'],
  );
});

test('渡し中のまま止まった件を拾い直す: 保存せずに取る件はダウンロード中へ', () => {
  const it = item({ state: 'retry', handing: { url: 'u', hash: 'h1', fileSize: 10 } });
  assert.deepEqual(adoptHanded(it, '42'), {
    state: 'downloading',
    jdId: '42',
    hash: 'h1',
    fileSize: 10,
    handing: undefined,
    note: undefined,
    error: undefined,
  });
});

test('渡し中のまま止まった件を拾い直す: コピーのある件は削除中へ（コピーを消してから見届ける）', () => {
  const it = item({ state: 'copied', destFileId: 'f1', handing: { url: 'u', hash: null } });
  const patch = adoptHanded(it, '7');
  assert.equal(patch.state, 'deleting');
  assert.equal(patch.jdId, '7');
  assert.equal(patch.hash, it.hash);
  assert.equal(patch.handing, undefined);
});

test('「先に落とす」を付けた共有の待ちの件から始める（同じ順位どうしはキューの順）', () => {
  const items = [item({ shareToken: 'a' }), item({ shareToken: 'a' }), item({ shareToken: 'b' }), item({ shareToken: 'b' })];
  setSharePriority(items, 'b', true, 1);
  assert.deepEqual(pickStarts(items, ctx({ parallel: 3 })), [items[2].id, items[3].id, items[0].id]);
});

test('後から「先に落とす」を付けた共有ほど先になり、外すとキューの順に戻る', () => {
  const items = [item({ shareToken: 'a' }), item({ shareToken: 'b' }), item({ shareToken: 'c' })];
  setSharePriority(items, 'b', true, 1);
  setSharePriority(items, 'c', true, 1);
  assert.deepEqual(pickStarts(items, ctx()), [items[2].id, items[1].id, items[0].id]);
  setSharePriority(items, 'c', false, 1);
  setSharePriority(items, 'b', false, 1);
  assert.deepEqual(pickStarts(items, ctx()), [items[0].id, items[1].id, items[2].id]);
  assert.equal(
    items.some((i) => 'priority' in i),
    false,
  );
});

test('終わった件には「先に落とす」を付けない', () => {
  const items = [item({ shareToken: 'a', state: 'done' }), item({ shareToken: 'a' })];
  assert.equal(setSharePriority(items, 'a', true, 1), 1);
  assert.equal(items[0].priority, undefined);
  assert.equal(items[1].priority, 1);
});

test('stateAfterDelete: 切り替えの片付けは pending に戻し、試した回数を増やさない', () => {
  const next = stateAfterDelete(item({ state: 'deleting', requeueAfterDelete: true, attempts: 2, note: 'x' }), 3);
  assert.equal(next.state, 'pending');
  assert.equal('attempts' in next, false);
  assert.equal(next.requeueAfterDelete, undefined);
  assert.equal('requeueAfterDelete' in next, true);
  assert.equal(next.note, undefined);
});

test('stateAfterDelete: jdId があれば downloading', () => {
  assert.equal(stateAfterDelete(item({ state: 'deleting', jdId: 'j' }), 3).state, 'downloading');
});

test('stateAfterDelete: 重複なら skipped', () => {
  const next = stateAfterDelete(item({ state: 'deleting', duplicate: true }), 3);
  assert.equal(next.state, 'skipped');
  assert.equal(next.duplicate, undefined);
});

test('stateAfterDelete: それ以外は retry、試した回数が上限なら error', () => {
  assert.equal(stateAfterDelete(item({ state: 'deleting', attempts: 1 }), 3).state, 'retry');
  assert.equal(stateAfterDelete(item({ state: 'deleting', attempts: 3 }), 3).state, 'error');
});

test('resetAfterSwitch: JD2に渡し済みならダウンロード中にし、前のアカウントのコピーの印を外す', () => {
  const next = resetAfterSwitch(
    item({ state: 'deleting', jdId: 'j', destFileId: 'd', beforeIds: ['x'], requeueAfterDelete: true }),
  );
  assert.equal(next.state, 'downloading');
  assert.equal(next.destFileId, undefined);
  assert.equal('destFileId' in next, true);
  assert.equal('beforeIds' in next, true);
  assert.equal('requeueAfterDelete' in next, true);
});

test('resetAfterSwitch: それ以外は待機中に戻し、試した回数は変えない', () => {
  const next = resetAfterSwitch(item({ state: 'copied', destFileId: 'd', copiedAt: 5, attempts: 2 }));
  assert.equal(next.state, 'pending');
  assert.equal('attempts' in next, false);
  assert.equal('destFileId' in next, true);
  assert.equal('copiedAt' in next, true);
});

test('requeueBeforeSwitch: 切り替えの準備中なら、コピーありの件は消して取り直す', () => {
  assert.equal(requeueBeforeSwitch(item({ state: 'copied' }), { reason: 'traffic' }), true);
  assert.equal(requeueBeforeSwitch(item({ state: 'copied' }), null), false);
  assert.equal(requeueBeforeSwitch(item({ state: 'copying' }), { reason: 'traffic' }), false);
});

test('周回の間隔: 担当が動いていれば1秒、見届けだけなら3秒、待つだけなら長め（待ちが解ける時刻が近ければそこまで）', () => {
  const now = 1_000_000;
  const refreshAt = now + 3_000;
  assert.equal(loopWaitMs({ working: 2, downloading: 3, now, refreshAt, wakeAt: [] }), LOOP_BUSY_MS);
  assert.equal(loopWaitMs({ working: 0, downloading: 1, now, refreshAt, wakeAt: [now + 500] }), LOOP_WATCH_MS);
  assert.equal(loopWaitMs({ working: 0, downloading: 0, now, refreshAt, wakeAt: [] }), LOOP_IDLE_MS);
  assert.equal(loopWaitMs({ working: 0, downloading: 0, now, refreshAt, wakeAt: [now + 4_000, now + 60_000] }), 4_000);
  // 過ぎた時刻は見ない。近すぎても1秒より短くはしない
  assert.equal(loopWaitMs({ working: 0, downloading: 0, now, refreshAt, wakeAt: [now - 5, 0] }), LOOP_IDLE_MS);
  assert.equal(loopWaitMs({ working: 0, downloading: 0, now, refreshAt, wakeAt: [now + 10] }), LOOP_BUSY_MS);
});

test('周回の間隔: ダウンロード中の件があれば、JD2 の様子を取り込む時刻に起きる（過ぎていれば待たない）', () => {
  const now = 1_000_000;
  assert.equal(loopWaitMs({ working: 0, downloading: 1, now, refreshAt: now + 400, wakeAt: [] }), 400);
  assert.equal(loopWaitMs({ working: 2, downloading: 1, now, refreshAt: now + 400, wakeAt: [] }), 400);
  assert.equal(loopWaitMs({ working: 2, downloading: 1, now, refreshAt: now - 5, wakeAt: [] }), 0);
  // ダウンロード中の件がなければ、取り込むものがないので起きない
  assert.equal(loopWaitMs({ working: 1, downloading: 0, now, refreshAt: now - 5, wakeAt: [] }), LOOP_BUSY_MS);
});

test('多めに渡すのは、「JD2に渡しておく数」が3以上で、強制開始がオフのときだけ', () => {
  const may = (maxDownloads: number, forceStart = false) => mayHandExtra({ maxDownloads, forceStart });
  assert.deepEqual([may(1), may(2), may(3), may(16)], [false, false, true, true]);
  assert.equal(may(3, true), false);
});

test('小さい件は、合わせて 64MB・16 件まで「JD2に渡しておく数」を超えて渡す', () => {
  const room = (items: number, bytes: number, size: number | null, extra = true) => hasJdRoom({ items, bytes }, size, 3, extra);
  // 数に空きがあれば、大きさは見ない
  assert.equal(room(2, 100 * GB, null), true);
  assert.equal(room(3, 60 * MB, 4 * MB), true);
  assert.equal(room(3, 60 * MB, 4 * MB + 1), false);
  assert.equal(room(EXTRA_SMALL.items, 0, 1), false);
  // 大きさの分からない件は、小さいとは言えない
  assert.equal(room(3, 0, null), false);
  assert.equal(room(3, Number.POSITIVE_INFINITY, 1), false);
  assert.equal(room(3, 0, 1, false), false);
});

test('JD2に渡し済みの大きさは、URL を出したときに分かった大きさを優先し、分からない件があれば無限大', () => {
  const a = item({ state: 'downloading', jdId: 'j', size: 5, fileSize: 7 });
  assert.equal(handedBytes([a, item({ size: 100 }), item({ state: 'done', size: 100 })]), 7);
  assert.equal(handedBytes([a, item({ state: 'downloading', jdId: 'k', size: null })]), Number.POSITIVE_INFINITY);
});

test('小さい件が続くときは、「JD2に渡しておく数」を超えて始める。大きい件が来たら、そこで止める', () => {
  const inJd = Array.from({ length: 3 }, () => item({ state: 'downloading', jdId: 'j', size: MB }));
  const small = [item({ size: MB }), item({ size: MB })];
  const big = item({ size: GB });
  const c = { maxDownloads: 3, extraSmall: true };
  assert.deepEqual(pickStarts([...inJd, ...small], ctx({ maxDownloads: 3 })), []);
  assert.deepEqual(
    pickStarts([...inJd, ...small], ctx(c)),
    small.map((i) => i.id),
  );
  // キューの順番は飛ばさない（大きい件がいつまでも始まらなくなるため）
  assert.deepEqual(pickStarts([...inJd, small[0], big, small[1]], ctx(c)), [small[0].id]);
  // 大きい件を落としている間は、小さい件も多めには渡さない
  assert.deepEqual(pickStarts([...inJd.slice(1), item({ state: 'downloading', jdId: 'j', size: GB }), ...small], ctx(c)), []);
});

test('JD2 の読み取りを待つだけの件は「同時に処理する数」に数えない。JD2に渡しておく数には数える', () => {
  const busy = [item(), item(), item()];
  const next = [item(), item(), item()];
  const running = new Set(busy.map((i) => i.id));
  assert.deepEqual(pickStarts([...busy, ...next], ctx({ running })), []);
  assert.deepEqual(pickStarts([...busy, ...next], ctx({ running, linkexDone: 2 })), [next[0].id, next[1].id]);
  assert.deepEqual(pickStarts([...busy, ...next], ctx({ running, linkexDone: 2, maxDownloads: 4 })), [next[0].id]);
});

test('JD2 の様子を取り込む間隔: 終わりそうな頃に合わせ、0.3〜3秒の間にする', () => {
  const next = (soonestMs: number, misses = 0, tookMs = 0) => nextRefreshMs({ soonestMs, misses, tookMs });
  assert.deepEqual([next(0), next(1_200), next(60_000)], [REFRESH_MIN_MS, 1_200, REFRESH_MAX_MS]);
  assert.equal(next(Number.POSITIVE_INFINITY), REFRESH_MAX_MS);
  // 見込みが外れ続けたら、間を空けていく
  assert.ok(next(0, 1) > next(0) && next(0, 3) > next(0, 1));
  assert.equal(next(0, 10), REFRESH_MAX_MS);
  // 一覧を取るのに時間がかかるなら（件数が多い）、その10倍は空ける
  assert.deepEqual([next(0, 0, 100), next(0, 0, 1_000)], [1_000, REFRESH_MAX_MS]);
});
