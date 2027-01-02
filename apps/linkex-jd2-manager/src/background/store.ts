import {
  ENGINE_KEY,
  EVENTS_KEY,
  HASHES_KEY,
  MAX_EVENTS,
  type EngineState,
  type EventEntry,
  type QueueItem,
} from '../shared/queue';
import { createSerial, settle } from '../shared/async';
import { createGroupCommit } from '../shared/group-commit';
import { errorText } from '../shared/error-text';
import { resetSince } from '../shared/item-transitions';
import { sameStage } from '../shared/scheduler';
import { createGlance, type Rev } from '../shared/glance';
import { migrateQueue, QUEUE_REV_KEY, queueWrites, readStoredQueue, writeChunks } from '../shared/queue-chunks';
import { glanceOf, inJd2, type QueueGlance } from '../shared/queue-glance';
import { mergeHashes, type HashRecords } from '../shared/records-io';
import { addHashes, allHashes, HASHES_NEW_KEY, readStoredHashes, replaceHashes, type StoredHashes } from '../shared/hash-store';

// 処理ログ。新しいものを先頭に、最大 MAX_EVENTS 件まで残す
const eventSerial = createSerial();
export function logEvent(level: EventEntry['level'], message: string): Promise<void> {
  return logEvents([[level, message]]);
}

/** 待たずに処理ログを書く（書けなくても処理は止めない。書けなかったことはコンソールに出す） */
export function logLater(level: EventEntry['level'], message: string): void {
  settle(logEvent(level, message), (e) => console.warn('処理ログを書けませんでした', message, e));
}

/**
 * 待たずに走らせる処理。失敗したら「what に失敗しました」と処理ログに残す
 * （拾わないと Service Worker のコンソールに出るだけで、原因を追えない）
 */
export function inBackground(what: string, p: Promise<unknown>): void {
  settle(p, (e) => {
    logLater('warn', `${what}に失敗しました: ${errorText(e)}`);
  });
}

/** ふつうの記録（info）を、まとめて書くまでためておく時間 */
const LOG_FLUSH_MS = 1_000;
/** まだ書いていない記録（古い順） */
let bufferedEvents: EventEntry[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * 処理ログに何件か書く（並べた順に書いたことにする）。
 * ログは書くたびに全体（約150KB）を読み書きし、専用ページも描き直す。1件落とすごとに何回も出るので、
 * ふつうの記録は少しためてから、まとめて1回で書く（待たずに返る）。警告とエラーは、ためていた分と一緒にすぐ書く
 */
export function logEvents(entries: [EventEntry['level'], string][]): Promise<void> {
  if (entries.length === 0) return Promise.resolve();
  const at = Date.now();
  bufferedEvents.push(...entries.map(([level, message]) => ({ at, level, message })));
  if (entries.some(([level]) => level !== 'info')) return flushEvents();
  flushTimer ??= setTimeout(() => {
    flushEvents().catch((e) => console.warn('処理ログを書けませんでした', e));
  }, LOG_FLUSH_MS);
  return Promise.resolve();
}

function flushEvents(): Promise<void> {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  return eventSerial(async () => {
    if (bufferedEvents.length === 0) return;
    const stored = await chrome.storage.local.get(EVENTS_KEY);
    const events = (stored[EVENTS_KEY] as EventEntry[] | undefined) ?? [];
    const batch = bufferedEvents;
    bufferedEvents = [];
    try {
      // 新しいものが先頭なので、後に出たものほど前に置く
      await chrome.storage.local.set({ [EVENTS_KEY]: [...[...batch].reverse(), ...events].slice(0, MAX_EVENTS) });
    } catch (e) {
      // 書けなかった分は、次に書くときに一緒に書く
      bufferedEvents = [...batch, ...bufferedEvents].slice(-MAX_EVENTS);
      throw e;
    }
  });
}

export function clearEvents(): Promise<void> {
  return eventSerial(async () => {
    bufferedEvents = [];
    await chrome.storage.local.set({ [EVENTS_KEY]: [] });
  });
}

/**
 * キューの中身を Service Worker の中に持っておく（指示役は毎秒、担当は段階ごとに読むため）。
 * キューを書き換えるのはこのファイルの mutateQueue だけなので、ここで書いた内容が常に最新になる
 * （画面は storage を読み、onChanged で変化を受け取る）。Service Worker が起き直したら storage から読み直す
 */
let queueCache: QueueItem[] | null = null;
let queueLoading: Promise<QueueItem[]> | null = null;
/** 保存してあるキューの印と、その要約（要るときに作る）。キューの配列は書き換えのたびに入れ替わるので、配列ごとに持つ */
const savedAs = new WeakMap<readonly QueueItem[], { rev: Rev; glance?: QueueGlance }>();
const queueGlance = createGlance<QueueGlance>('queueGlance', QUEUE_REV_KEY);

/** 同時に頼まれても、読むのは1回だけにする（古い形からの移し替えを、書き換えと重ねないため） */
async function loadQueue(): Promise<QueueItem[]> {
  if (queueCache) return queueCache;
  queueLoading ??= readAndMigrate().finally(() => {
    queueLoading = null;
  });
  return queueLoading;
}

/** storage からキューを読む。v2.10.1 までの1つのキーで残っていたら、分けた形に移す */
async function readAndMigrate(): Promise<QueueItem[]> {
  const { items, legacy, rev } = await readStoredQueue();
  savedAs.set(items, { rev: legacy ? await migrateQueue(items) : rev });
  queueCache = items;
  return items;
}

/** 変わったかたまりだけを保存する */
async function saveQueue(items: QueueItem[]): Promise<void> {
  const before = await loadQueue();
  const { set, remove } = queueWrites(before, items);
  savedAs.set(items, { rev: Object.keys(set).length > 0 ? await writeChunks(set) : savedAs.get(before)!.rev });
  // 余ったかたまりは、残っていても読まれない。消せなくても保存はできているので、失敗にしない
  if (remove.length > 0) {
    await chrome.storage.local.remove(remove).catch((e) => console.warn('余ったキューのキーを消せませんでした', e));
  }
}

/**
 * 持っているキューをそのまま見る（写さないので、書き換えてはいけない。書き換えは mutateQueue・updateItem などで）。
 * 何万件もあると写すだけで重いので、見るだけならこちらを使う。書き換えのたびに新しい配列に入れ替わるので、
 * 受け取った中身が後から変わることはない
 */
export function peekQueue(): Promise<readonly QueueItem[]> {
  return loadQueue();
}

/** キューの要約。キューをまだ読んでいなければ、置いてある要約で答える（今のキューに合うものが無ければ、全体を読む） */
export async function peekGlance(): Promise<QueueGlance> {
  if (!queueCache) {
    const kept = await queueGlance.read();
    if (kept) return kept;
  }
  const items = await loadQueue();
  const saved = savedAs.get(items)!;
  saved.glance ??= glanceOf(items);
  const { rev, glance } = saved;
  queueGlance.keep(rev, () => glance);
  return glance;
}

/** JD2 で落としている件（写しではない）。無ければ、キュー全体を読まずに空を返す（止まっている間も1分ごとに呼ばれるため） */
export async function peekInJd2(): Promise<QueueItem[]> {
  if (!queueCache && (await peekGlance()).jdIds.length === 0) return [];
  return (await loadQueue()).filter(inJd2);
}

/** 1件だけ写して返す（なければ undefined）。書き換えても保存されない */
export async function readItem(id: string): Promise<QueueItem | undefined> {
  const item = (await loadQueue()).find((i) => i.id === id);
  return item && structuredClone(item);
}

/** キューが書き換わるのを待つ（指示役が、待っている間に足された件・外された件にすぐ気づくため） */
function signal() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
let queueChanged = signal();
export function nextQueueChange(): Promise<void> {
  return queueChanged.promise;
}

/**
 * キューの書き換えは頼まれた順に1本ずつ当て（同時に書き換えて内容が消えるのを防ぐ）、保存はまとめて行う。
 * 保存している間に頼まれた書き換えは、次の1回の保存にまとめる（キュー全体の保存は重いため）。
 * 写しを書き換えて、保存できてから入れ替える（保存に失敗したら、持っている中身も元のまま）
 */
const commitQueue = createGroupCommit<QueueItem[]>({
  load: loadQueue,
  save: saveQueue,
  commit: (items) => {
    queueCache = items;
    const changed = queueChanged;
    queueChanged = signal();
    changed.resolve();
  },
});

export function mutateQueue<T>(fn: (items: QueueItem[]) => T): Promise<T> {
  return commitQueue(fn);
}

/**
 * 何件かだけを書き換える。patchOf が返した中身を当てた、新しい件に置きかえる（null なら、その件はそのまま）。
 * 変えない件は写さずに使い回すので、キューが何万件あっても軽い。書いた後の件を返す
 */
function patchQueue(patchOf: (item: QueueItem) => Partial<QueueItem> | null): Promise<QueueItem[]> {
  return commitQueue(
    (items) => {
      const now = Date.now();
      const written: QueueItem[] = [];
      for (const [index, item] of items.entries()) {
        const patch = patchOf(item);
        if (!patch) continue;
        const next = { ...item, ...patch, updatedAt: now };
        items[index] = next;
        written.push({ ...next });
      }
      return written;
    },
    (items) => items.slice(),
  );
}

/**
 * キュー全体を見て書く中身を決め、1件だけを書き換える（ほかの件は写さないので、fn の中で書き換えてはいけない）。
 * 決めた中身を返す
 */
export function updateSeeingAll<P extends Partial<QueueItem>>(id: string, fn: (items: readonly QueueItem[]) => P): Promise<P> {
  return commitQueue(
    (items) => {
      const patch = fn(items);
      const index = items.findIndex((i) => i.id === id);
      if (index >= 0) items[index] = { ...items[index], ...patch, updatedAt: Date.now() };
      return patch;
    },
    (items) => items.slice(),
  );
}

/** pick が選んだ共有の件を、まとめてキューから外す。外した件を返す（ほかの件は写さない） */
export function removeShares(pick: (items: readonly QueueItem[]) => ReadonlySet<string>): Promise<QueueItem[]> {
  return commitQueue(
    (items) => {
      const tokens = pick(items);
      const removed: QueueItem[] = [];
      let kept = 0;
      for (const item of items) {
        if (tokens.has(item.shareToken)) removed.push(item);
        else items[kept++] = item;
      }
      items.length = kept;
      return removed;
    },
    (items) => items.slice(),
  );
}

export function updateItem(id: string, patch: Partial<QueueItem>): Promise<QueueItem | null> {
  return updateWith(id, () => patch);
}

/**
 * 書く直前の件を見て、書く中身を決めてから書く（読んでから書くまでの間に、ほかの処理に書き換えられないように）。
 * fn が null を返したら書かない。書いた後の件（書かなければ null）を返す
 */
export async function updateWith(id: string, fn: (current: QueueItem) => Partial<QueueItem> | null): Promise<QueueItem | null> {
  const [written] = await patchQueue((item) => (item.id === id ? fn(structuredClone(item)) : null));
  return written ?? null;
}

/**
 * 件が snapshot と同じ段階のままなら patch を書いて true。ほかの処理（切り替えの片付け・キューから外す）で
 * 書き換えられていたら書かずに false（古い件の続きとして書くと、片付けた結果を上書きしてしまう）。
 * 段階の途中で担当自身が書き換える件（保存を始めた後の失敗など）には updateIfNotReset を使う
 */
export async function updateIfSameStage(snapshot: QueueItem, patch: Partial<QueueItem>): Promise<boolean> {
  return (await updateWith(snapshot.id, (current) => (sameStage(snapshot, current) ? patch : null))) !== null;
}

/**
 * 担当が段階を始めた後に、担当の外から戻されて（切り替えの片付け）・外されていなければ patch を書く。
 * 担当自身の書き込み（保存を始めたなど）では止めない。書いた後の件（書かなければ null）を返す
 */
export function updateIfNotReset(snapshot: QueueItem, patch: Partial<QueueItem>): Promise<QueueItem | null> {
  return updateWith(snapshot.id, (current) => (resetSince(snapshot, current) ? null : patch));
}

/** 複数の件をまとめて1回で書き換える（キュー全体の書き込みは重いため） */
export async function updateItems(
  patches: Map<string, Partial<QueueItem>>,
  /** 書き換える直前の状態で確かめる条件（読んでから書くまでに別の操作で変わっていたら書かない） */
  when: (item: QueueItem) => boolean = () => true,
): Promise<void> {
  if (patches.size === 0) return;
  await patchQueue((item) => {
    const patch = patches.get(item.id);
    return patch && when(item) ? patch : null;
  });
}

export async function readEngine(): Promise<EngineState> {
  const stored = await chrome.storage.local.get(ENGINE_KEY);
  return (stored[ENGINE_KEY] as EngineState | undefined) ?? { paused: true, message: '停止中', updatedAt: Date.now() };
}

/** 全体の状態が書き換わるのを待つ（指示役が、待っている間の一時停止・開始にすぐ気づくため） */
let engineChanged = signal();
export function nextEngineChange(): Promise<void> {
  return engineChanged.promise;
}

// 全体の状態の書き換えも1本にまとめる。
// 読んでから書くまでの間に別の書き換え（一時停止など）が入ると、古い値で上書きして消してしまうため
const engineSerial = createSerial();
export function writeEngine(
  patch: Partial<EngineState>,
  /** 書く直前の状態で確かめる条件。合わなければ書かない（止まった後に、止まる前の状況で上書きしないため） */
  when: (current: EngineState) => boolean = () => true,
): Promise<EngineState> {
  const run = async () => {
    const current = await readEngine();
    if (!when(current)) return current;
    // 中身が変わらないなら書かない（空き待ちの間は毎秒同じ表示を書こうとするため。
    // 書くたびにアイコンの件数を数え直す処理が走る）
    const same = Object.entries(patch).every(([k, v]) => current[k as keyof EngineState] === v);
    if (same) return current;
    const next = { ...current, ...patch, updatedAt: Date.now() };
    await chrome.storage.local.set({ [ENGINE_KEY]: next });
    const changed = engineChanged;
    engineChanged = signal();
    changed.resolve();
    return next;
  };
  return engineSerial(run);
}

/**
 * ダウンロード済みの記録（中身のハッシュ → 名前・時刻）。重複の省略に使う。
 * 消さない限り増え続けるので、キューと同じく Service Worker の中に持っておき、1件ごとに全体を読み直さない。
 * 保存の形は shared/hash-store.ts（足した分だけを書く）。書き換えるのはこのファイルだけ
 */
let hashCache: StoredHashes | null = null;

async function loadHashes(): Promise<StoredHashes> {
  if (hashCache) return hashCache;
  const stored = await readStoredHashes();
  hashCache ??= stored;
  return hashCache;
}

/** 保存できてから、持っている中身を入れ替える */
async function saveHashes({ next, set }: { next: StoredHashes; set: Record<string, HashRecords> }): Promise<void> {
  await chrome.storage.local.set(set);
  hashCache = next;
}

/** ダウンロード済みの中身のハッシュ（キューに入れるときに、同じ中身を除くために使う） */
export async function downloadedHashes(): Promise<Set<string>> {
  return new Set(Object.keys(allHashes(await loadHashes())));
}

/** その中身をダウンロード済みか */
export async function isDownloaded(hash: string): Promise<boolean> {
  const { base, added } = await loadHashes();
  return Boolean(added[hash] ?? base[hash]);
}

// ダウンロード済みの記録の書き換えも1本にまとめる（同時に書くと片方の記録が消えるため）
const withHashLock = createSerial();

/** ダウンロード済みの記録（重複の省略に使う）を全部消す */
export function clearHashes(): Promise<void> {
  return withHashLock(async () => {
    await chrome.storage.local.remove([HASHES_KEY, HASHES_NEW_KEY]);
    hashCache = { base: {}, added: {} };
  });
}

/** ダウンロード済みの記録から、指定した中身だけを消す。消した数を返す */
export function removeHashes(hashes: string[]): Promise<number> {
  return withHashLock(async () => {
    const all = allHashes(await loadHashes());
    let removed = 0;
    for (const hash of hashes) {
      if (all[hash]) {
        delete all[hash];
        removed++;
      }
    }
    if (removed === 0) return 0;
    await saveHashes(replaceHashes(all));
    return removed;
  });
}

/** 書き出したファイルから読んだ記録を足す（同じ中身は新しいほうを残す）。新しく増えた数を返す */
export function importHashes(add: HashRecords): Promise<number> {
  return withHashLock(async () => {
    const all = allHashes(await loadHashes());
    const added = mergeHashes(all, add);
    await saveHashes(replaceHashes(all));
    return added;
  });
}

/** まだ無い記録だけを足す（ある分の名前と時刻は変えない）。足した数を返す */
export function addMissingHashes(add: HashRecords): Promise<number> {
  return withHashLock(async () => {
    const all = allHashes(await loadHashes());
    const missing = Object.entries(add).filter(([hash]) => !all[hash]);
    if (missing.length) await saveHashes(replaceHashes({ ...all, ...Object.fromEntries(missing) }));
    return missing.length;
  });
}

/** ダウンロード済みとして記録する（何件かまとめて1回で書く） */
export function rememberHashes(entries: { hash: string; name: string }[]): Promise<void> {
  if (entries.length === 0) return Promise.resolve();
  return withHashLock(async () => {
    const at = Date.now();
    const add = Object.fromEntries(entries.map(({ hash, name }) => [hash, { name, at }]));
    await saveHashes(addHashes(await loadHashes(), add));
  });
}
