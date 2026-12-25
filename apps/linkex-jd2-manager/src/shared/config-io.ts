/**
 * 設定と見張りの一覧を、ファイルに書き出す・読み込むための形（storage は触らない）。
 * アカウントに関わるもの（ログイン情報・アカウントの記録・切り替えに使わないアカウント）は入れない
 */
import { checkJdUrl } from './jd-url.ts';
import { DEFAULT_SETTINGS, normalizeSettings, type Settings } from './settings.ts';
import { normalizeWatches, type WatchedShare } from './share-watch.ts';

const EXPORT_KIND = 'linkex-jd2/config';

/** 書き出す設定（アカウントに関わるものを除く） */
export type PortableSettings = Omit<Settings, 'accountsDisabled'>;

export function exportConfig(settings: Settings, watches: WatchedShare[], now: number): string {
  const { accountsDisabled: _accounts, ...portable } = settings;
  return JSON.stringify({ kind: EXPORT_KIND, version: 1, exportedAt: now, settings: portable, watches }, null, 1);
}

export type ParsedConfig =
  | {
      ok: true;
      /** ファイルにあった設定だけ（無い項目は今のまま。知らない項目は捨てる） */
      settings: Partial<PortableSettings>;
      watches: WatchedShare[];
      /** 読み込めずに飛ばしたもの（画面に出す文） */
      skipped: string[];
    }
  | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 書き出したファイル（JSON）を読む。形が違えば、理由を添えて断る */
export function parseConfig(text: string): ParsedConfig {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSONとして読めません。「書き出す」で作ったファイルを選んでください' };
  }
  if (!isObject(data) || data.kind !== EXPORT_KIND || !isObject(data.settings)) {
    return { ok: false, error: '設定のファイルではありません。設定の「書き出す」で作ったファイルを選んでください' };
  }
  const given = data.settings;
  const skipped: string[] = [];
  // 型の違う値・範囲の外の値は、保存してある設定を読むときと同じくそろえる
  const normalized = normalizeSettings(given);
  const picked = Object.keys(DEFAULT_SETTINGS).filter((k) => k !== 'accountsDisabled' && k in given);
  const settings = Object.fromEntries(picked.map((k) => [k, normalized[k as keyof Settings]])) as Partial<PortableSettings>;
  if (settings.jdUrl !== undefined) {
    const checked = checkJdUrl(settings.jdUrl);
    if (checked.ok) settings.jdUrl = checked.url;
    else {
      delete settings.jdUrl;
      skipped.push(`JD2の接続先（${checked.error}）`);
    }
  }
  const rawWatches = Array.isArray(data.watches) ? data.watches : [];
  const watches = normalizeWatches(rawWatches);
  if (watches.length < rawWatches.length)
    skipped.push(`見張り ${rawWatches.length - watches.length}件（形が崩れているか、重なっています）`);
  return { ok: true, settings, watches, skipped };
}
