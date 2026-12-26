// JD2 の対応サイトのページの右下に出す、送るボタン（中身は src/entrypoints/page-button.ts）。
// 出すのは、利用者が許可したサイト（optional_host_permissions）の、JD2 が中身を読めるページだけ。
// 許可していないサイトのタブは URL も見えないので、何もしない。Gofile のページには専用のツールバーがあるので出さない。
import { browser } from 'wxt/browser';
import { ago, priorSends, type SendListReply, validHistory } from '@/utils/cnl';
import type { Settings } from '@/utils/settings';
import { ALL_SITES, GOFILE_SITE, siteOrigins, type SiteMatch } from '@/utils/sites';
import { getSettings, serialQueue, type TabId } from './core';
import { getSites, matchPage } from './plugins';
import { contentKeyOf, sendPage } from './send';

// ページのボタンに渡す様子。sent: 前に送った時の「3 日前」など（送っていなければ null）
export interface ButtonState {
  site: string;
  sent: string | null;
}

const hiddenSites = (s: Settings): string[] => (Array.isArray(s.buttonHidden) ? s.buttonHidden : []);

/** ボタンを出してよいページなら、その中身。違えば null */
async function buttonPage(url: string | undefined): Promise<SiteMatch | null> {
  const page = await matchPage(url);
  if (!page || page.site === GOFILE_SITE) return null;
  return hiddenSites(await getSettings()).includes(page.site) ? null : page;
}

/** タブのページにボタンを出す（ページが変わるたびに呼ぶ。もう出ていれば、様子だけ新しくなる） */
export async function offerButton(tabId: TabId, url: string | undefined): Promise<void> {
  if (!url || !(await buttonPage(url))) return;
  await browser.scripting.executeScript({ target: { tabId }, files: ['/page-button.js'] }).catch(() => {});
}

/** 開いているタブに出す（許可をもらった時・拡張機能が新しくなった時） */
export async function offerToOpenTabs(): Promise<void> {
  for (const t of await browser.tabs.query({})) {
    if (t.id != null && t.url && !t.discarded && t.status !== 'unloaded') await offerButton(t.id, t.url);
  }
}

// ---- ボタンからの頼み（そのページの URL だけを使い、ページから届いた中身は使わない）----
export async function buttonState(url: string | undefined): Promise<ButtonState | null> {
  const page = await buttonPage(url);
  if (!page) return null;
  const { sendHistory } = (await browser.storage.local.get('sendHistory')) as { sendHistory?: unknown };
  const [prior] = priorSends([page.url], validHistory(sendHistory), contentKeyOf(await getSites()));
  return { site: page.site, sent: prior ? ago(prior.at) : null };
}

/** again: 前に送ったものでも、もう一度送る（ボタンで確かめたあと） */
export async function sendFromButton(tab: { id?: TabId; url?: string }, again: boolean): Promise<SendListReply> {
  const page = await buttonPage(tab.url);
  if (!page) return { error: 'JD2 が対応していないページです' };
  return sendPage(page.url, { prior: again ? 'send' : 'ask', ...(tab.id == null ? {} : { tabId: tab.id }) });
}

// そのサイトを開いているタブのボタンを、今の設定に合わせる（出さない設定なら、ボタンが自分で消える）
async function touchButtons(site: string): Promise<void> {
  const sites = await getSites();
  for (const t of await browser.tabs.query({})) {
    if (t.id == null || t.discarded || sites.match(t.url)?.site !== site) continue;
    await browser.scripting.executeScript({ target: { tabId: t.id }, files: ['/page-button.js'] }).catch(() => {});
  }
}

// ---- サイトごとの出す・出さない ----
const withHidden: <T>(fn: () => Promise<T>) => Promise<T> = serialQueue();

/**
 * on: 出さないサイトから外す（許可は、押した画面が先にもらっておく）。
 * off: 出さないサイトに入れ、そのサイトだけの許可は返す（すべてのサイトを許可している時は、そのまま）
 */
export const setButton = (site: string, on: boolean): Promise<void> =>
  withHidden(async () => {
    const rest = hiddenSites(await getSettings()).filter((s) => s !== site);
    await browser.storage.sync.set({ buttonHidden: on ? rest : [...rest, site] });
    await touchButtons(site);
    if (on) return;
    if (await browser.permissions.contains({ origins: ALL_SITES })) return;
    await browser.permissions.remove({ origins: siteOrigins((await getSites()).domains(site)) }).catch(() => {});
  });
