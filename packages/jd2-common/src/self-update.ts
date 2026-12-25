/**
 * 拡張機能のフォルダの中身が新しい版に入れ替わったのを見つけて、自分を読み込み直す決まり。
 *
 * 「展開して読み込む」で入れた拡張機能は、フォルダの中身を替えても、「再読み込み」を押すまで前の版のまま動く。
 * フォルダのファイルは読むたびに今の中身が返るので、そこにある manifest.json の版と、動いている版を比べれば分かる
 */
import { sleep } from './async.ts';

/** 切り替えの記録（どの版へ切り替えようとしたか）。次に別の版が見つかったら、新しい記録に替わる */
export interface SelfUpdateRecord {
  to: string;
  /** 作業中なので待った回数（NOTICE_AT まで数える） */
  waits?: number;
  /** もう読み込み直した。それでも版が変わらなければ、繰り返さずに手での「再読み込み」に任せる */
  tried?: boolean;
}

export interface SelfUpdateDeps {
  /** 動いている版 */
  loaded: () => string;
  /** 拡張機能のフォルダにあるファイルを読む。無ければ null */
  read: (path: string) => Promise<string | null>;
  /** 作業中か（読み込み直すと、途中の作業が切れる） */
  busy: () => Promise<boolean>;
  load: () => Promise<SelfUpdateRecord | undefined>;
  save: (record: SelfUpdateRecord) => Promise<void>;
  /** 作業中なので、終わったら切り替えることを知らせる（1つの版につき1回） */
  notice: (version: string) => Promise<void>;
  /** 読み込み直す */
  reload: (version: string) => Promise<void>;
}

/** 新しい版を見つけてから確かめ直すまでの間。ファイルを入れ替えている途中で読み込み直すと、拡張機能が壊れて止まるため */
export const SETTLE_MS = 10_000;
/** この回数続けて待ったら知らせる。1回目は、画面からの短い頼みにたまたま重なっただけのことが多い */
const NOTICE_AT = 2;

interface ManifestFiles {
  version?: unknown;
  icons?: Record<string, string>;
  background?: { service_worker?: string };
  action?: { default_popup?: string };
  options_ui?: { page?: string };
  content_scripts?: { js?: string[]; css?: string[] }[];
}

/** manifest.json を読む。無い・書いている途中（JSON として読めない）・版が無いときは null */
async function readManifest(read: SelfUpdateDeps['read']): Promise<(ManifestFiles & { version: string }) | null> {
  const text = await read('manifest.json');
  if (text === null) return null;
  try {
    const manifest = JSON.parse(text) as ManifestFiles;
    return typeof manifest.version === 'string' ? { ...manifest, version: manifest.version } : null;
  } catch {
    return null;
  }
}

/** manifest.json に書いてあるファイル。1つでも無いと、ブラウザは拡張機能を読み込めない */
export function manifestFiles(m: ManifestFiles): string[] {
  const files = [
    m.background?.service_worker,
    m.action?.default_popup,
    m.options_ui?.page,
    ...Object.values(m.icons ?? {}),
    ...(m.content_scripts ?? []).flatMap((c) => [...(c.js ?? []), ...(c.css ?? [])]),
  ];
  return [...new Set(files.filter((f): f is string => !!f))];
}

/**
 * 確かめる関数を作る。ときどき呼ぶと、入れ替わっていれば（作業中でなければ）読み込み直す。
 * 前の確かめがまだ終わっていなければ、何もしない
 */
export function createSelfUpdate(deps: SelfUpdateDeps): () => Promise<void> {
  let checking = false;
  return async () => {
    if (checking) return;
    checking = true;
    try {
      await check(deps);
    } finally {
      checking = false;
    }
  };
}

async function check(deps: SelfUpdateDeps): Promise<void> {
  const found = await readManifest(deps.read);
  if (!found || found.version === deps.loaded()) return;
  const to = found.version;
  const saved = await deps.load();
  const record: SelfUpdateRecord = saved?.to === to ? saved : { to };
  if (record.tried) return;

  await sleep(SETTLE_MS);
  const settled = await readManifest(deps.read);
  if (settled?.version !== to) return;
  const files = await Promise.all(manifestFiles(settled).map(deps.read));
  if (files.includes(null)) return;

  if (await deps.busy()) {
    const waits = (record.waits ?? 0) + 1;
    if (waits > NOTICE_AT) return;
    await deps.save({ ...record, waits });
    if (waits === NOTICE_AT) await deps.notice(to);
    return;
  }
  await deps.save({ ...record, tried: true });
  await deps.reload(to);
}
