// packages/jd2-common（2つの拡張機能で共通の部品）のテスト。
// 呼び直しの細かい確かめは jd2-request.test.ts、列の順番は async.test.ts にある
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createSerial } from '../../../packages/jd2-common/src/async.ts';
import { receivedBeforeGone } from '../../../packages/jd2-common/src/links.ts';
import { originRuleUpdate } from '../../../packages/jd2-common/src/origin-rule.ts';
import { fetchJd, jdApiUrl, QUICK } from '../../../packages/jd2-common/src/request.ts';
import { groupTabs, splitDuplicates } from '../../../packages/jd2-common/src/tabs.ts';

test('重複タブ：最初に開いたタブを残し、ピン留めがあればそれを優先する。ピン留めは閉じない', () => {
  const tab = (id: number, key: string | null, pinned = false) => ({ id, key, pinned });
  const groups = groupTabs([tab(5, 'a'), tab(2, 'b'), tab(3, 'a'), tab(9, null)], (t) => t.key);
  assert.deepEqual([...groups.keys()], ['a', 'b']);
  const ids = (list: { id: number; pinned: boolean }[]) => {
    const { keep, dups } = splitDuplicates(list);
    return [keep.id, dups.map((t) => t.id)];
  };
  assert.deepEqual(ids(groups.get('a')!), [3, [5]]);
  assert.deepEqual(ids([tab(1, 'a'), tab(4, 'a', true), tab(6, 'a', true)]), [4, [1]]);
  assert.deepEqual(ids([tab(1, 'a')]), [1, []]);
});

test('ずっとつながらなければ、決めた回数だけ呼んで null を返す', async () => {
  let calls = 0;
  const waits: number[] = [];
  const opts = {
    fetchFn: async () => {
      calls++;
      throw new TypeError('Failed to fetch');
    },
    sleep: async (ms: number) => void waits.push(ms),
  };
  assert.equal(await fetchJd('http://127.0.0.1:3128/x', opts), null);
  assert.deepEqual([calls, waits], [8, [200, 400, 800, 1600, 2000, 2000, 2000]]);
  calls = 0;
  assert.equal(await fetchJd('http://127.0.0.1:3128/x', { ...opts, ...QUICK }), null);
  assert.equal(calls, 5);
});

test('JD2 の URL は、引数を順番どおり JSON にして並べる（無ければ ? も付けない）', () => {
  assert.equal(jdApiUrl('http://h:1', 'jd/version', []), 'http://h:1/jd/version');
  assert.equal(
    jdApiUrl('http://h:1', 'config/get', ['a&b', null, { x: 1 }]),
    'http://h:1/config/get?%22a%26b%22&null&%7B%22x%22%3A1%7D',
  );
});

test('Origin を外す規則は、この拡張機能から決めた宛先へのリクエストだけを対象にする', () => {
  assert.deepEqual(originRuleUpdate('ext-id'), {
    removeRuleIds: [1],
    addRules: [
      {
        id: 1,
        priority: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
        condition: {
          requestDomains: ['127.0.0.1', 'localhost'],
          initiatorDomains: ['ext-id'],
          resourceTypes: ['xmlhttprequest', 'other'],
        },
      },
    ],
  });
  assert.deepEqual(originRuleUpdate('ext-id', ['pc2']).addRules[0].condition.requestDomains, ['pc2']);
});

test('消える前に受け取り終えたか：足りている・最後の速さで間に合う（ゆとり2倍）なら true', () => {
  const seen = { bytes: 500, speed: 100, at: 0, running: true };
  assert.equal(receivedBeforeGone({ ...seen, bytes: 1000, running: false }, 1000, 0), true);
  assert.equal(receivedBeforeGone(seen, 1000, 2_500), true);
  assert.equal(receivedBeforeGone(seen, 1000, 2_499), false);
  assert.equal(receivedBeforeGone({ ...seen, running: false }, 1000, 60_000), false);
  assert.equal(receivedBeforeGone({ ...seen, speed: 0 }, 1000, 60_000), false);
});

test('列の中の失敗は、呼んだ側に返しつつ onError にも知らせ、次の処理は動かす', async () => {
  const seen: unknown[] = [];
  const run = createSerial((e) => seen.push(e));
  const failed = run(() => Promise.reject(new Error('x')));
  const next = run(() => 'next');
  await assert.rejects(failed, /x/);
  assert.equal(await next, 'next');
  assert.equal(seen.length, 1);
});
