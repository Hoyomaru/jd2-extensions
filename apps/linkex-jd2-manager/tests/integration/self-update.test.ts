// 新しい版への切り替え（決まりそのもののテストは tests/self-update.test.ts）
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { file, withWorld } from '../support/world.ts';
import type { World } from '../support/world.ts';

const DASHBOARD = 'chrome-extension://test-extension-id/dashboard.html#queue';
const put = (w: World, version: string) => {
  w.extension.files['manifest.json'] = JSON.stringify({ version });
};
/** 見回りを1回起こし、確かめ直しが終わるまで進める */
const check = async (w: World) => {
  await w.tick();
  await w.advance(10_000);
};

test('処理中は待って1回だけ知らせ、一時停止して手が空いたら読み込み直す', async () => {
  await withWorld({ files: [file('a')] }, async (w) => {
    w.linkex.addAccount('u1', 'A');
    await w.send({ type: 'queue.start' });
    await w.until('ダウンロード中', () => w.queue()[0]!.state === 'downloading');
    put(w, '1.1.0');
    for (let i = 0; i < 3; i++) await check(w);
    assert.equal(w.extension.reloads, 0);
    assert.equal(w.notifications.filter((n) => n.id === 'update').length, 1);

    await w.send({ type: 'queue.pause' });
    await check(w);
    assert.equal(w.extension.reloads, 1);
    assert.ok(w.log().some((m) => m.includes('新しい版（1.1.0）が入ったので')));
    // JD2 に渡した件はそのまま残る
    assert.equal(w.queue()[0]!.state, 'downloading');
  });
});

test('JD2 が応えず、専用ページの問い合わせが返らない間でも読み込み直す（読むだけの頼みは待たない）', async () => {
  await withWorld({ files: [] }, async (w) => {
    const release = w.hold('downloadcontroller/getSpeedInBps');
    const asked = w.send({ type: 'jd.active' });
    put(w, '1.1.0');
    await check(w);
    assert.equal(w.extension.reloads, 1);
    release();
    await asked;
  });
});

test('専用ページを見ている間は待つ。見ていなければ読み込み直し、同じ場所に開き直す', async () => {
  await withWorld({ files: [] }, async (w) => {
    w.extension.pages.push({ id: 7, url: DASHBOARD, windowId: 3, index: 2, active: true });
    w.extension.focusedWindow = 3;
    put(w, '1.1.0');
    await check(w);
    assert.equal(w.extension.reloads, 0);

    w.extension.focusedWindow = 4;
    await check(w);
    assert.equal(w.extension.reloads, 1);

    // 読み込み直すと、専用ページは閉じ、更新の知らせが来る
    w.extension.pages.length = 0;
    await w.installed();
    await w.installed();
    assert.deepEqual(w.extension.opened, [{ url: DASHBOARD, windowId: 3, index: 2, active: true }]);
  });
});
