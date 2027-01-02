/**
 * 結合テストの土台。本物の Service Worker のコード（src/background/index.ts から先の全部）を、
 * 偽の chrome・Linkex・JD2 と作り物の時計で動かす。
 *
 * - 読むたびに vi.resetModules() で読み込み済みのモジュールを捨てるので、再起動のたびに中の変数はまっさらになる
 * - テストは storage・偽の Linkex・偽の JD2 の様子だけを見る（中の関数は呼ばない）。ファイルの分け方を変えても直さずに済む
 */
import assert from 'node:assert/strict';
import { vi } from 'vitest';
import { ENGINE_KEY, EVENTS_KEY, HASHES_KEY, QUEUE_KEY } from '../../src/shared/queue.ts';
import { HASHES_NEW_KEY } from '../../src/shared/hash-store.ts';
import { QUEUE_CHUNKS_KEY, queueWrites } from '../../src/shared/queue-chunks.ts';
import type { EngineState, EventEntry, QueueItem } from '../../src/shared/queue.ts';
import type { HashRecords } from '../../src/shared/records-io.ts';
import { SETTINGS_KEY } from '../../src/shared/settings.ts';
import type { Settings } from '../../src/shared/settings.ts';
import { createFakeChrome } from './fake-chrome.ts';
import { createFakeInbox } from './fake-inbox.ts';
import type { FakeInbox } from './fake-inbox.ts';
import { createFakeJd2, parseJdUrl } from './fake-jd2.ts';
import type { FakeJd2 } from './fake-jd2.ts';
import { createFakeLinkex } from './fake-linkex.ts';
import type { FakeLinkex } from './fake-linkex.ts';

/** ダウンロード URL の宛先。中身の種類を調べる読み取り（先頭の数バイト）に MP4 の頭を返す */
export const CDN_HOST = 'cdn.fastspeedcdn.com';
/** リンクの受け口の接続先（設定に入れたときだけ呼ばれる） */
export const INBOX_URL = 'http://127.0.0.1:8750';
const MP4_HEAD = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode('ftypisom'), 0, 0, 2, 0]);

/** 作り物の時計の始まり */
const START_AT = Date.UTC(2026, 0, 15);
/** 時計を進める刻み。この間に起きることの順番は、本物と違うことがある */
const STEP_MS = 50;

/** 待っている非同期の処理（偽の chrome は setImmediate で返す）を進める */
async function flush(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

function startClock(now: number): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now });
}

export interface World {
  linkex: FakeLinkex;
  jd: FakeJd2;
  inbox: FakeInbox;
  /** storage.local の書き込み回数（キーごと） */
  writes: (key: string) => number;
  /** storage.local の読み取り回数（キーごと） */
  reads: (key: string) => number;
  /** 失敗させる storage の呼び出し（'session.get'・'session.set'・'local.set' など） */
  broken: Set<string>;
  /** アイコンに出ている文字と説明 */
  icon: { text: string; title: string };
  /** storage の中身（直接見る・置くため） */
  stored: { local: Record<string, unknown>; session: Record<string, unknown> };
  notifications: { id: string; title: string; message: string }[];
  /** 拡張機能のフォルダと、開いている専用ページ */
  extension: ReturnType<typeof createFakeChrome>['extension'];
  /** 拡張機能を更新したときの知らせ（onInstalled）を出す */
  installed: () => Promise<void>;
  /** 裏の埋め込みページ（offscreen）を開いているか */
  frameOpen: () => boolean;
  /**
   * JD2 の API（パス）か CDN（CDN_HOST）の応答を止める。返した関数を呼ぶと続きを返す
   * （頼みは届いていて、返事を待っている形になる）
   */
  hold: (target: string) => () => void;
  queue: () => QueueItem[];
  /** storage.local に今あるキー */
  storedKeys: () => string[];
  item: (fileId: string) => QueueItem;
  engine: () => EngineState;
  /** 処理ログ（古い順） */
  log: () => string[];
  hashes: () => string[];
  /** ダウンロード済みの記録の中身 */
  hashRecords: () => HashRecords;
  /** 拡張機能の画面からの頼みを送る */
  send: (message: Record<string, unknown>) => Promise<any>;
  /** 返事を待たずに送る（途中で Service Worker を止めるときに使う。時計も進めない） */
  post: (message: Record<string, unknown>) => void;
  /** 1分ごとの見回りを起こす */
  tick: () => Promise<void>;
  /** 時計を進める */
  advance: (ms: number) => Promise<void>;
  /** cond が真になるまで時計を進める。limitMs たっても真にならなければ失敗 */
  until: (what: string, cond: () => boolean, limitMs?: number) => Promise<void>;
  /** Service Worker を止める（続きは動かない）。downMs の間だけ止めておき、1分ごとの見回りで起こす */
  restart: (downMs?: number) => Promise<void>;
  /** 拡張機能を読み込み直す・更新する（storage.session が消え、更新の知らせが来る） */
  reinstall: () => Promise<void>;
}

export const TOKEN = 'share1';

/** 共有のファイルを作る（id・名前・大きさ・中身のハッシュ） */
export const file = (id: string, size = 1_000) => ({ id, name: `${id}.mp4`, size, hash: `hash-${id}_${size}` });

/** 待機中の件（共有 share1 のファイル） */
export function pendingItem(f: ReturnType<typeof file>): QueueItem {
  return {
    id: `${TOKEN}:${f.id}`,
    shareToken: TOKEN,
    shareName: '共有',
    sourceFileId: f.id,
    name: f.name,
    size: f.size,
    relDir: '共有',
    outName: f.name,
    hash: f.hash,
    state: 'pending',
    attempts: 0,
    addedAt: START_AT,
    updatedAt: START_AT,
  };
}

/** 偽物を用意して Service Worker を起こし、fn を動かす。終わったら片付ける */
export async function withWorld(
  opts: {
    files: ReturnType<typeof file>[];
    settings?: Partial<Settings>;
    /** キューを v2.10.1 までの形（1つのキー）で置く */
    legacyQueue?: boolean;
  },
  fn: (w: World) => Promise<void>,
): Promise<void> {
  const g = globalThis as any;
  const realFetch = g.fetch;
  const realChrome = g.chrome;
  startClock(START_AT);

  const linkex = createFakeLinkex();
  linkex.addShare(TOKEN, '共有', opts.files);
  const jd = createFakeJd2();
  const inbox = createFakeInbox();
  const holds = new Map<string, Promise<void>>();

  const fake = createFakeChrome({ onFrameRequest: (body) => answerFrame(linkex, body) });
  const local = fake.chrome.storage.local;
  const items = opts.files.map(pendingItem);
  if (opts.legacyQueue) local.data[QUEUE_KEY] = items;
  else Object.assign(local.data, queueWrites(null, items).set);
  local.data[SETTINGS_KEY] = { apiIntervalMs: 0, ...opts.settings };
  g.chrome = fake.chrome;
  g.fetch = (input: string, init?: RequestInit) =>
    fake.call(async () => {
      const own = fake.chrome.runtime.getURL('');
      if (input.startsWith(own)) {
        const text = fake.extension.files[input.slice(own.length)];
        if (text === undefined) throw new TypeError('Failed to fetch');
        return new Response(text);
      }
      if (input.startsWith(INBOX_URL)) return inbox.fetch(input, init);
      if (!jd.online) throw new TypeError('Failed to fetch');
      const url = new URL(input);
      if (url.hostname === CDN_HOST) {
        await holds.get(CDN_HOST);
        return new Response(MP4_HEAD, { status: 206 });
      }
      const { path, params } = parseJdUrl(url);
      const { status, body } = jd.handle(path, params);
      await holds.get(path);
      return new Response(JSON.stringify(body), { status });
    });

  const load = async () => {
    vi.resetModules();
    const { startBackground } = await import('../../src/background/index.ts');
    startBackground();
  };

  const post = (message: Record<string, unknown>, onAnswer: (res: unknown) => void) =>
    fake.chrome.runtime.onMessage.emit(
      message,
      { id: fake.chrome.runtime.id, url: fake.chrome.runtime.getURL('dashboard.html') },
      onAnswer,
    );

  const w: World = {
    linkex,
    jd,
    inbox,
    writes: (key) => fake.writes.get(`local.${key}`) ?? 0,
    reads: (key) => fake.reads.get(`local.${key}`) ?? 0,
    broken: fake.broken,
    icon: fake.icon,
    stored: { local: local.data, session: fake.chrome.storage.session.data },
    notifications: fake.notifications,
    extension: fake.extension,
    async installed() {
      fake.chrome.runtime.onInstalled.emit({ reason: 'update' });
      await flush();
    },
    frameOpen: fake.frameOpen,
    hold(target) {
      let release: () => void = () => undefined;
      holds.set(
        target,
        new Promise<void>((r) => {
          release = r;
        }),
      );
      return () => {
        holds.delete(target);
        release();
      };
    },
    queue: () =>
      Array.from({ length: (local.data[QUEUE_CHUNKS_KEY] as number | undefined) ?? 0 }).flatMap(
        (_, i) => local.data[`queue:${i}`] as QueueItem[],
      ),
    storedKeys: () => Object.keys(local.data),
    item(fileId) {
      const found = w.queue().find((i) => i.sourceFileId === fileId);
      assert.ok(found, `キューに ${fileId} がありません`);
      return found as QueueItem;
    },
    engine: () => local.data[ENGINE_KEY] as EngineState,
    log: () => ((local.data[EVENTS_KEY] as EventEntry[] | undefined) ?? []).map((e) => e.message).reverse(),
    hashRecords: () => ({ ...(local.data[HASHES_KEY] as HashRecords), ...(local.data[HASHES_NEW_KEY] as HashRecords) }),
    hashes: () => [HASHES_KEY, HASHES_NEW_KEY].flatMap((k) => Object.keys((local.data[k] as object | undefined) ?? {})),
    post: (message) => void post(message, () => undefined),
    async send(message) {
      let answer: any;
      post(message, (res) => {
        answer = res;
      });
      await w.until(`${message.type} の返事`, () => answer !== undefined);
      assert.ok(answer.ok, `${message.type}: ${answer.error}`);
      return answer.data;
    },
    async tick() {
      fake.chrome.alarms.onAlarm.emit({ name: 'tick' });
      await w.advance(5_000);
    },
    async advance(ms) {
      for (let left = ms; left > 0; left -= STEP_MS) {
        await flush();
        vi.advanceTimersByTime(Math.min(STEP_MS, left));
      }
      await flush();
    },
    async until(what, cond, limitMs = 60_000) {
      await flush();
      const deadline = Date.now() + limitMs;
      while (!cond()) {
        if (Date.now() >= deadline) {
          assert.ok(
            false,
            [
              `${limitMs / 1000}秒たっても「${what}」になりません`,
              JSON.stringify({ queue: w.queue(), engine: w.engine() }, null, 1),
              ...w.log(),
            ].join('\n'),
          );
        }
        await w.advance(STEP_MS);
      }
    },
    async restart(downMs = 30_000) {
      fake.kill();
      await flush();
      // 止めた世代のタイマーを捨てる
      const now = Date.now();
      vi.useRealTimers();
      startClock(now + downMs);
      fake.revive();
      await load();
      fake.chrome.alarms.onAlarm.emit({ name: 'tick' });
      await flush();
    },
    async reinstall() {
      fake.kill();
      for (const key of Object.keys(w.stored.session)) delete w.stored.session[key];
      await w.restart(0);
      await w.installed();
    },
  };

  try {
    await load();
    await flush();
    await fn(w);
  } finally {
    fake.kill();
    await flush();
    vi.useRealTimers();
    g.fetch = realFetch;
    g.chrome = realChrome;
  }
}

/** 裏の埋め込みページ（content/drive-frame.ts）の代わりに答える */
function answerFrame(linkex: FakeLinkex, body: any): unknown {
  switch (body.kind) {
    case 'ping':
      return { ok: true, ready: true, path: '/drive/all' };
    case 'call': {
      const { method, path, params, data } = body.req;
      // 本物の linkexBridgeCall と同じく、頼んだときのアカウントでなければ送らない
      if (body.req.expectUid && body.req.expectUid !== linkex.currentUid)
        return { ok: false, error: 'account_changed', authEntries: [] };
      const res = linkex.handle(method, path, method === 'get' ? params : data);
      if (res.status === 200) return { ok: true, data: res.body };
      return {
        ok: false,
        error: res.body.message,
        detail: res.body,
        status: res.status,
        retryAfter: res.headers['retry-after'] ?? null,
        authEntries: [],
      };
    }
    case 'walk': {
      const share = linkex.shares.get(body.token);
      if (!share) return { ok: false, error: 'not found' };
      const files = share.files.map((f) => ({ id: f.id, name: f.name, size: f.size, hash: f.hash, folders: [] }));
      return { ok: true, shareName: share.name, files, requests: 1 };
    }
    case 'progress':
      return null;
    case 'accounts':
      if (linkex.hideAccounts) return null;
      return {
        currentUid: linkex.currentUid,
        accounts: [...linkex.accounts.values()].map((a) => ({
          uid: a.uid,
          name: a.name,
          email: '',
          status: a.uid === linkex.currentUid ? 'online' : 'logged_out',
          stampAt: 0,
          hasSecret: true,
          cachedTraffic: null,
        })),
        removed: [],
      };
    case 'switch': {
      const fromUid = linkex.currentUid;
      linkex.currentUid = body.toUid;
      return { ok: true, fromUid };
    }
    case 'accountTraffic': {
      const a = linkex.accounts.get(body.uid);
      return a ? { ok: true, used: a.usedTraffic, total: a.totalTraffic } : { ok: false, error: 'not_found' };
    }
    default:
      throw new Error(`偽の埋め込みページは ${body.kind} に答えられません`);
  }
}
