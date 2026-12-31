/**
 * 道具（tools/linkex-owned）が拡張機能のフォルダに置いた「手元にあるファイル」の記録を、自動で取り込む。1分ごとの見回りから呼ぶ。
 *
 * 記録は 10MB を超えることがあるので、毎回は小さい目印だけを読み、新しいときだけ本体を読む。
 * 道具は本体・目印の順に書く。本体の日時が目印と違えば書いている途中なので、次の見回りに回す
 */
import { parseHashExport } from '../shared/records-io';
import { errorText } from '../shared/error-text';
import { notify } from './notify';
import { readOwnFile, whileHandling } from './self-update';
import { addMissingHashes, logEvent } from './store';

export const OWNED_MARK = 'owned.json';
export const OWNED_DATA = 'owned-data.json';
/** 最後に取り込んだ記録の日時 */
export const OWNED_KEY = 'ownedImported';

function readJson(text: string | null): any {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function importOwned(): Promise<void> {
  const at = readJson(await readOwnFile(OWNED_MARK))?.exportedAt;
  if (typeof at !== 'number' || (await chrome.storage.local.get(OWNED_KEY))[OWNED_KEY] === at) return;
  const text = await readOwnFile(OWNED_DATA);
  if (text === null || readJson(text)?.exportedAt !== at) return;
  const parsed = parseHashExport(text);
  if (parsed.ok) {
    const added = await addMissingHashes(parsed.hashes);
    const total = Object.keys(parsed.hashes).length;
    const body = `${total.toLocaleString()}件のうち、新しい ${added.toLocaleString()}件を足しました。共有を追加すると、同じ中身のファイルは省かれます`;
    await logEvent('info', `手元にあるファイルの記録を取り込みました: ${body}`);
    await notify('owned', '手元にあるファイルの記録を取り込みました', body);
  } else {
    await logEvent('warn', `手元にあるファイルの記録を取り込めませんでした: ${parsed.error}`);
  }
  await chrome.storage.local.set({ [OWNED_KEY]: at });
}

let checking = false;

/** 前の取り込みが終わっていなければ、何もしない。取り込んでいる間は、自分を読み込み直さない */
export async function checkOwnedFiles(): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    await whileHandling('hashes.import', importOwned());
  } catch (e) {
    await logEvent('warn', `手元にあるファイルの記録を取り込めませんでした: ${errorText(e)}`);
  } finally {
    checking = false;
  }
}
