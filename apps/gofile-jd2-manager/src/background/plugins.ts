// JD2 が対応しているサイトの一覧（プラグインが持っている URL の形）を、JD2 のローカル API から取ってきて残す。
// 見分け方の決まりは src/utils/sites.ts。storage.local の jdPlugins・jdPluginsAt を書くのはここだけ。
// 一覧は約 600KB あるので、中身が変わった時だけ書く（書くと、storage の変化を見ている所すべてに届くため）。
import { browser } from 'wxt/browser';
import { createSites, type PluginPatterns, type SiteMatch, type Sites } from '@/utils/sites';
import { errorText } from './core';
import { getPluginPatterns, jdBase } from './jd2';

export const PLUGINS_ALARM = 'plugins';
const PERIOD_MIN = 30;
// ふだんは半日ごと。見分けられない URL を送ろうとした時は、これより古ければ取り直してから、もう一度見る
const FRESH_MS = 12 * 3_600_000;
const RETRY_MS = 10 * 60_000;

interface Stored {
  jdPlugins?: PluginPatterns;
  jdPluginsAt?: number;
}

// 組み立てに 10 ミリ秒ほどかかるので、service worker が動いている間は使い回す
let built: Promise<Sites> | null = null;
export function getSites(): Promise<Sites> {
  built ??= (browser.storage.local.get('jdPlugins') as Promise<Stored>).then(
    ({ jdPlugins }) => createSites(jdPlugins ?? {}),
    (e: unknown) => {
      built = null;
      throw e;
    },
  );
  return built;
}

/** 取り直す（設定の画面の「取り直す」からも呼ぶ） */
export async function refreshPlugins(): Promise<{ count: number } | { error: string }> {
  try {
    const base = await jdBase();
    if (!base) return { error: 'JD2 のローカル API の接続先が空なので、対応サイトの一覧を取れません' };
    const patterns = await getPluginPatterns(base);
    const { jdPlugins } = (await browser.storage.local.get('jdPlugins')) as Stored;
    if (JSON.stringify(jdPlugins) !== JSON.stringify(patterns)) {
      await browser.storage.local.set({ jdPlugins: patterns });
      built = null;
    }
    await browser.storage.local.set({ jdPluginsAt: Date.now() });
    return { count: (await getSites()).size };
  } catch (e) {
    return { error: errorText(e) };
  }
}

const olderThan = async (ms: number) =>
  Date.now() - (((await browser.storage.local.get('jdPluginsAt')) as Stored).jdPluginsAt ?? 0) > ms;

/** 一覧を JD2 から取れたことがあるか（ない間は、対応していないとは言い切れない） */
export const hasPlugins = async (): Promise<boolean> =>
  !!((await browser.storage.local.get('jdPluginsAt')) as Stored).jdPluginsAt;

/** 古くなっていれば取り直す（30 分ごとと、ブラウザの起動・拡張機能の更新の時）。JD2 が動いていなければ、次の回にまた試す */
export async function pluginsTick(): Promise<void> {
  if (await olderThan(FRESH_MS)) await refreshPlugins();
}
export const schedulePlugins = () => browser.alarms.create(PLUGINS_ALARM, { periodInMinutes: PERIOD_MIN });

// 見分けられない URL のたびに JD2 を待たないよう、取り直しは間をあける
let triedAt = 0;
/** 送ろうとした URL が見分けられない時に呼ぶ。JD2 の一覧が新しくなっているかもしれないので取り直し、取れたら true */
export async function refreshForUnknown(): Promise<boolean> {
  if (Date.now() - triedAt < RETRY_MS || !(await olderThan(RETRY_MS))) return false;
  triedAt = Date.now();
  return 'count' in (await refreshPlugins());
}

/** 開いているページが、JD2 の対応サイトのものか（ファイルを直接指す URL は入れない） */
export async function matchPage(url: string | undefined): Promise<SiteMatch | null> {
  const m = (await getSites()).match(url);
  return m && !m.direct ? m : null;
}
