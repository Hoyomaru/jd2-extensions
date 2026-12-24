import { HASHES_KEY } from './queue.ts';
import type { HashRecords } from './records-io.ts';

/**
 * ダウンロード済みの記録の保存の形。本体と、最近足した分の2つのキーに分けて置く。
 * 1つのキーにまとめると、1件終わるたびに全体（何万件もあると数MB）を書き直し、開いている画面にも全体が届くため。
 *
 * - `downloadedHashes`：本体。v2.14.0 までと同じ形なので、移し替えはいらない
 * - `downloadedHashesNew`：本体にまだ入れていない、最近足した分。HASHES_NEW_MAX 件たまったら本体へまとめる
 *
 * 2つのキーを変えるときは、必ず1回の set で書く（一部だけ書かれて、記録が消えることがないように）
 */
export const HASHES_NEW_KEY = 'downloadedHashesNew';
export const HASHES_NEW_MAX = 500;

export interface StoredHashes {
  base: HashRecords;
  added: HashRecords;
}

type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;

const asRecords = (v: unknown) => (v as HashRecords | undefined) ?? {};

export async function readStoredHashes(): Promise<StoredHashes> {
  const stored = await chrome.storage.local.get([HASHES_KEY, HASHES_NEW_KEY]);
  return { base: asRecords(stored[HASHES_KEY]), added: asRecords(stored[HASHES_NEW_KEY]) };
}

export function allHashes({ base, added }: StoredHashes): HashRecords {
  return { ...base, ...added };
}

/** 記録を足した後の形と、書くキー。ふだんは足した分のキーだけを書く */
export function addHashes(
  current: StoredHashes,
  add: HashRecords,
  max = HASHES_NEW_MAX,
): { next: StoredHashes; set: Record<string, HashRecords> } {
  const added = { ...current.added, ...add };
  if (Object.keys(added).length < max) return { next: { base: current.base, added }, set: { [HASHES_NEW_KEY]: added } };
  return replaceHashes({ ...current.base, ...added });
}

/** 記録を丸ごと入れ替えた後の形と、書くキー（消す・読み込む・本体へまとめるとき） */
export function replaceHashes(all: HashRecords): { next: StoredHashes; set: Record<string, HashRecords> } {
  return { next: { base: all, added: {} }, set: { [HASHES_KEY]: all, [HASHES_NEW_KEY]: {} } };
}

/**
 * 記録の変わり方。足されただけなら、足された中身のハッシュ。
 * 消された・本体へまとめられたなど、読み直しがいるなら 'reload'。記録の変化でなければ null
 */
export function hashChange(changes: Changes): string[] | 'reload' | null {
  if (changes[HASHES_KEY]) return 'reload';
  const change = changes[HASHES_NEW_KEY];
  if (!change) return null;
  const now = asRecords(change.newValue);
  if (Object.keys(asRecords(change.oldValue)).some((hash) => !now[hash])) return 'reload';
  return Object.keys(now);
}

/** 画面で記録を受け取る。初めに今の中身を、その後は変わるたびに全体を渡す（届くのは変わったキーだけ） */
export function watchHashes(onHashes: (hashes: HashRecords) => void): void {
  /** 読み終わるまでは null */
  let current: StoredHashes | null = null;
  /** 読んでいる間に変わった（読んだ中身が古いかもしれないので、読み直す） */
  let changedWhileLoading = false;

  const load = async () => {
    let read: StoredHashes;
    do {
      changedWhileLoading = false;
      read = await readStoredHashes();
    } while (changedWhileLoading);
    current = read;
    onHashes(allHashes(read));
  };
  chrome.storage.onChanged.addListener((changes: Changes, area) => {
    if (area !== 'local' || hashChange(changes) === null) return;
    if (!current) {
      changedWhileLoading = true;
      return;
    }
    if (changes[HASHES_KEY]) current.base = asRecords(changes[HASHES_KEY].newValue);
    if (changes[HASHES_NEW_KEY]) current.added = asRecords(changes[HASHES_NEW_KEY].newValue);
    onHashes(allHashes(current));
  });
  void load().catch((e) => console.warn('ダウンロード済みの記録を読めませんでした', e));
}
