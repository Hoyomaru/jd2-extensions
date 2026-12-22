import assert from 'node:assert/strict';
import { test } from 'vitest';
import { linkexBridgeCall } from '../src/background/linkex-bridge.ts';
import { ACCOUNT_CHANGED } from '../src/shared/linkex-transient.ts';
import { judgeLogin } from '../src/shared/auth.ts';

/** ページの通信部品が失敗を返す、Linkex のドライブのページを偽物で作る */
function failingPage(storage: Record<string, string>) {
  const g = globalThis as any;
  g.window = g;
  g.__linkexJd2KeepAlive = true;
  g.__linkexJd2Client = {
    get: async () => {
      throw Object.assign(new Error('Request failed with status code 401'), { response: { status: 401 } });
    },
    post: async () => {
      throw new Error('no');
    },
    instance: { request: () => undefined },
  };
  const keys = Object.keys(storage);
  g.localStorage = {
    get length() {
      return keys.length;
    },
    key: (i: number) => keys[i] ?? null,
    getItem: (k: string) => storage[k] ?? null,
  };
}

const cache = JSON.stringify({
  currentUid: '2',
  users: {
    '2': {
      profile: { nickname: 'ほよまる', email: 'secret-mail@example.com' },
      credentials: { token: 'SECRET-TOKEN', refreshToken: 'SECRET-REFRESH', access_token: 'SECRET-SNAKE' },
    },
  },
});

test('失敗したとき、ログイン判定のためにページから出すのは形だけで、トークンもメールも出さない', async () => {
  failingPage({ linkex_user_cache_v1: cache, other_key: 'SECRET-OTHER' });
  const res = await linkexBridgeCall({ method: 'get', path: '/x' } as any);
  assert.equal(res.ok, false);
  const text = JSON.stringify(res);
  for (const secret of [
    'SECRET-TOKEN',
    'SECRET-REFRESH',
    'SECRET-SNAKE',
    'secret-mail@example.com',
    'ほよまる',
    'SECRET-OTHER',
  ]) {
    assert.equal(text.includes(secret), false, `${secret} が出ている`);
  }
  // 判定はこれまでどおりできる
  assert.equal(judgeLogin((res as any).authEntries), true);
});

test('トークンが空なら、ログインしていないと判定できる', async () => {
  failingPage({ linkex_credentials: JSON.stringify({ token: '', refreshToken: '' }) });
  const res = await linkexBridgeCall({ method: 'get', path: '/x' } as any);
  assert.equal(judgeLogin((res as any).authEntries), false);
});

test('読めない形の値は出さず、判定は「分からない」になる', async () => {
  failingPage({ linkex_credentials: 'SECRET-RAW-TOKEN' });
  const res = await linkexBridgeCall({ method: 'get', path: '/x' } as any);
  assert.equal(JSON.stringify(res).includes('SECRET-RAW-TOKEN'), false);
  assert.equal(judgeLogin((res as any).authEntries), null);
});

/** 通信部品をまだ取り出していないページ。scripts は module スクリプトの URL、resources は読んだ資源の URL */
function pageWithSources(scripts: string[], resources: string[]) {
  const g = globalThis as any;
  g.window = g;
  g.__linkexJd2KeepAlive = true;
  delete g.__linkexJd2Client;
  delete g.__linkexJd2WalkClient;
  g.document = { querySelectorAll: () => scripts.map((src) => ({ src })) };
  g.performance.getEntriesByType = () => resources.map((name) => ({ name }));
}

test('ほかのホストのスクリプトは、URL の形が同じでも import しない', async () => {
  const { linkexBridgeWalkShare } = await import('../src/background/linkex-bridge.ts');
  const evil = ['https://evil.example/drive/assets/js/index-abc.js', 'http://www.linkex.io/drive/assets/js/index-abc.js'];
  pageWithSources(evil, ['https://cdn.example/landing/assets/js/index-x.js']);
  assert.deepEqual(await linkexBridgeCall({ method: 'get', path: '/x' } as any), { ok: false, error: 'index_not_found' });
  assert.deepEqual(await linkexBridgeWalkShare('t', 1), { ok: false, error: 'index_not_found' });
});

test('Linkex の出どころか（https の linkex.io・l2e.click だけ）', async () => {
  const { isLinkexUrl } = await import('../src/shared/linkex-origin.ts');
  assert.equal(isLinkexUrl('https://www.linkex.io/drive/assets/js/index-a.js'), true);
  assert.equal(isLinkexUrl('https://linkex.io/x'), true);
  assert.equal(isLinkexUrl('https://l2e.click/landing/assets/js/index-a.js'), true);
  assert.equal(isLinkexUrl('https://www.l2e.click/x'), true);
  assert.equal(isLinkexUrl('http://www.linkex.io/x'), false);
  assert.equal(isLinkexUrl('https://www.linkex.io.evil.example/x'), false);
  assert.equal(isLinkexUrl('https://evil-linkex.io/x'), false);
  assert.equal(isLinkexUrl('not a url'), false);
});

test('頼んだときのアカウントと違えば送らずに断り、同じ・分からないなら送る', async () => {
  const g = globalThis as any;
  const run = async (stored: Record<string, string>, expectUid?: string) => {
    failingPage(stored);
    const sent: unknown[] = [];
    g.__linkexJd2Client.post = async (path: string) => {
      sent.push(path);
      return { code: 0 };
    };
    const res = await linkexBridgeCall({ method: 'post', path: '/x', ...(expectUid ? { expectUid } : {}) });
    return { res, sent: sent.length };
  };
  const as = (uid: unknown) => ({ linkex_user_cache_v1: JSON.stringify({ currentUid: uid }) });

  // 断るときは、今のアカウントの番号も返さない
  assert.deepEqual(await run(as('u2'), 'u1'), { res: { ok: false, error: ACCOUNT_CHANGED }, sent: 0 });
  assert.equal((await run(as('u1'), 'u1')).sent, 1);
  assert.equal((await run(as('u2'))).sent, 1);
  assert.equal((await run(as(null), 'u1')).sent, 1);
  assert.equal((await run({}, 'u1')).sent, 1);
  assert.equal((await run({ linkex_user_cache_v1: '{' }, 'u1')).sent, 1);
});
