// ダウンロード済み（JD2 へ送り、JD2 で落とし終えたコンテンツ）の記録と、済みのタブを閉じる処理。
// storage.local の done に { contentId: 済みにした時刻 } で覚える。期限なし、DONE_MAX を超えたら古いものから消す。
// JD2 につながる時は、送ったものをいったん jdPending（JD2 待ち）に置き、JD2 で落とし終えたのを見届けてから done に移す。
import { browser } from 'wxt/browser';
import { contentIdFromUrl, isContentId, nameFromTitle } from '@/utils/gofile';
import { capDone, isDone, mergeDone, parseDoneExport } from '@/utils/settings';
import {
  capDropped,
  checkJdUrl,
  decidePending,
  DROP_TEXT,
  type DroppedRecord,
  type DropReason,
  linksByContent,
  linksOf,
  type PendingRecord,
  pendingState,
  startPending,
  watchIdFromUrl,
} from '@/utils/jd2';
import { nameFromPageTitle } from '@/utils/sites';
import { tabUrl, within, withLog, type Tab, type TabId } from './core';
import { getDone, getDropped, getPending, getUnwatched } from './log';
import { closeBatch, inBatches } from './close';
import { jdBase, pingJd, queryAll } from './jd2';
import { nameList, notify } from './notify';
import { getSites } from './plugins';

// JD2 待ちの見張り：1 分ごと。待ちがなくなったら止める
export const JD_WATCH_ALARM = 'jdWatch';

// JD2 へ送れた時（send.ts から）。
// JD2 につながれば JD2 待ちにして見張りを始め、つながらなければ（見届けない設定でも）今すぐ済みにする。
// つながらずに済みにした数は unwatched に残し（ポップアップに出す）、初めての時だけ通知する。次につながったら消す。
// #file= 付き（フォルダの一部のファイルだけ送った）は覚えない。フォルダ全体を済みにすると、
// 残りのファイルを取りに戻れなくなるため。
// Gofile のほかのサイトは、落とし終えたのを知らせるだけで、済みには残さない（タブを閉じないため）。つながらない時は何もしない。
// sentAt: 送り始めた時刻（JD2 の応答を待つ間に JD2 に入ったリンクも、今回送った分として数えるため）
// dir: 送った保存先（もう一度送る時に使う）
export async function markDone(urls: string[], senderTabId: TabId | undefined, sentAt: number, dir?: string): Promise<void> {
  const sites = await getSites();
  const ids = urls
    .filter((u) => !/#file=/i.test(u))
    .map((u) => watchIdFromUrl(u, sites))
    .filter((id): id is string => !!id);
  if (!ids.length) return;
  // 送ったタブ自身は閉じない（そのまま残りの操作を続けられるように）
  // （送ってすぐ閉じたタブは覚えない）
  const sender = senderTabId != null ? await browser.tabs.get(senderTabId).catch(() => null) : null;
  if (sender) await allowDone(sender.id!);
  // 知らせに出す名前。分かるのは、送ったタブが開いているコンテンツだけ
  const senderId = watchIdFromUrl(sender?.url, sites);
  const senderSite = sites.match(sender?.url)?.site;
  const senderName =
    senderId && senderSite && !isContentId(senderId)
      ? nameFromPageTitle(sender?.title, senderSite)
      : nameFromTitle(sender?.title);
  const base = await jdBase();
  const watch =
    !!base &&
    (await pingJd(base).then(
      () => true,
      () => false,
    ));
  const firstUnwatched = await withLog(async () => {
    const now = Date.now();
    const unwatched = await getUnwatched();
    await forgetDropped(ids); // 送り直したので、前の結果は片付ける
    if (!watch) {
      const gofile = ids.filter(isContentId);
      if (!gofile.length) return false;
      const done = await getDone();
      for (const id of gofile) done[id] = now;
      // 見届けない設定（接続先が空）なら、頼まれたとおりなので知らせない
      await browser.storage.local.set({ done: capDone(done), ...(base ? { unwatched: unwatched + gofile.length } : {}) });
      return !!base && !unwatched;
    }
    if (unwatched) await browser.storage.local.remove('unwatched');
    const pending = await getPending();
    for (const id of ids) pending[id] = startPending(pending[id], id === senderId ? senderName : null, sentAt, dir);
    await browser.storage.local.set({ jdPending: pending });
    return false;
  });
  if (firstUnwatched) {
    await notify(
      'unwatched',
      '落とし終えるのを見届けられません',
      'JD2 のローカル API につながらないので、送れた時点で「済み」にしました。JD2 の詳細設定で「Deprecated Api」をオンにすると、落とし終えてから済みにします（見届けなくてよければ、設定の画面で接続先を空にしてください）',
    );
  }
  if (watch) {
    await browser.alarms.create(JD_WATCH_ALARM, { periodInMinutes: 1 });
    void watchPending();
  }
}

// 「確かめられなかった」の一覧から消す（withLog の列の中で呼ぶ）
async function forgetDropped(ids: string[]): Promise<void> {
  const dropped = await getDropped();
  if (!ids.some((id) => Object.hasOwn(dropped, id))) return;
  await saveDropped(Object.fromEntries(Object.entries(dropped).filter(([id]) => !ids.includes(id))));
}
const saveDropped = (dropped: DroppedRecord) =>
  Object.keys(dropped).length ? browser.storage.local.set({ jdDropped: dropped }) : browser.storage.local.remove('jdDropped');

// 1 件ずつ片付ける（ポップアップの一覧から）。待ち・「確かめられなかった」のどちらにあっても、一覧から外す。
// done: 済みにする（自分で確かめた時）。false なら、済みにせずに消す（JD2 のダウンロードはそのまま）
export const settleOne = (id: string, { done }: { done: boolean }): Promise<void> =>
  withLog(async () => {
    const pending = await getPending();
    const waiting = Object.hasOwn(pending, id);
    if (!waiting && !Object.hasOwn(await getDropped(), id)) return; // もう片付いている（古い画面から届いた）
    if (done && isContentId(id)) {
      const all = await getDone();
      all[id] = Date.now();
      await browser.storage.local.set({ done: capDone(all) });
    }
    await forgetDropped([id]);
    if (!waiting) return;
    const next = Object.fromEntries(Object.entries(pending).filter(([key]) => key !== id));
    if (Object.keys(next).length) await browser.storage.local.set({ jdPending: next });
    else await browser.storage.local.remove('jdPending');
  });

// 送った時の保存先（一覧にあるもの）。覚えていなければ undefined
export const sentDirOf = (id: string): Promise<string | undefined> =>
  withLog(async () => {
    const [pending, dropped] = [await getPending(), await getDropped()];
    return (Object.hasOwn(pending, id) ? pending[id] : Object.hasOwn(dropped, id) ? dropped[id] : undefined)?.dir;
  });

// 起きた時（ブラウザの起動・拡張機能の更新）に、JD2 待ちが残っていれば見張りを続ける
export async function resumeWatch(): Promise<void> {
  if (Object.keys(await getPending()).length) await browser.alarms.create(JD_WATCH_ALARM, { periodInMinutes: 1 });
}

// JD2 待ちを、JD2 の一覧で見て進める（1 分ごとと、送った直後）。重ねて動かさない
let watching = false;
export async function watchPending(): Promise<void> {
  if (watching) return;
  watching = true;
  try {
    if (!Object.keys(await getPending()).length) {
      await browser.alarms.clear(JD_WATCH_ALARM);
      return;
    }
    const base = await jdBase();
    // 見届けない設定に変えた時は、待っていたものを今の動き（送れたら済み）と同じく済みにする
    const lists = base ? await queryAll(base).catch(() => null) : null;
    if (base && !lists) return; // JD2 につながらない回は何もしない（次の回にまた見る）
    const finished: string[] = [];
    const dropped: { id: string; name: string; named: boolean; dir?: string; why: DropReason }[] = [];
    const failed: string[] = [];
    const left = await withLog(async () => {
      const pending = await getPending();
      const done = await getDone();
      const now = Date.now();
      const next: PendingRecord = {};
      const sites = Object.keys(pending).every(isContentId) ? undefined : await getSites();
      const downloads = linksByContent(lists?.downloads ?? [], sites);
      const grabbed = linksByContent(lists?.grabbed ?? [], sites);
      let changedDone = false;
      for (const [id, entry] of Object.entries(pending)) {
        const r = lists
          ? decidePending(entry, linksOf(downloads, id, sites), linksOf(grabbed, id, sites).length, now)
          : { verdict: 'done' as const, next: entry, why: undefined };
        const name = entry.name ?? id;
        if (r.verdict === 'done') {
          if (isContentId(id)) {
            done[id] = now;
            changedDone = true;
          }
          finished.push(name);
        } else if (r.verdict === 'wait') {
          const state = pendingState(entry.sentAt, linksOf(downloads, id, sites), linksOf(grabbed, id, sites).length);
          if (state === 'failed' && !entry.failNoticed) failed.push(name);
          next[id] = { ...r.next, state, ...(entry.failNoticed || state === 'failed' ? { failNoticed: true } : {}) };
        } else {
          const { dir } = entry;
          dropped.push({ id, name, named: !!entry.name, ...(dir === undefined ? {} : { dir }), why: r.why ?? 'expired' });
        }
      }
      if (dropped.length) {
        const all = await getDropped();
        for (const { id, name, named, dir, why } of dropped)
          all[id] = { ...(named ? { name } : {}), ...(dir === undefined ? {} : { dir }), why, at: now };
        await saveDropped(capDropped(all, now));
      }
      if (changedDone) await browser.storage.local.set({ done: capDone(done) });
      if (Object.keys(next).length) await browser.storage.local.set({ jdPending: next });
      else await browser.storage.local.remove('jdPending');
      return Object.keys(next).length;
    });
    if (!left) await browser.alarms.clear(JD_WATCH_ALARM);
    // 見届けない設定に変えたための済みは、落とし終えたのを見ていないので知らせない
    if (lists) await notifyWatched(finished, dropped, failed, left);
  } finally {
    watching = false;
  }
}

// 見届けた結果を知らせる（1 回の見張りの分をまとめて）
async function notifyWatched(
  finished: string[],
  dropped: { name: string; why: DropReason }[],
  failed: string[],
  left: number,
): Promise<void> {
  if (finished.length) {
    const rest = left ? `\n残り ${left} 件` : '';
    await notify('done', `JD2 で ${finished.length} 件を落とし終えました`, nameList(finished) + rest);
  }
  if (failed.length) {
    await notify(
      'failed',
      `${failed.length} 件に、JD2 で失敗したファイルがあります`,
      `${nameList(failed)}\nJD2 でやり直すと、続けて見届けます`,
    );
  }
  if (dropped.length) {
    const whys = [...new Set(dropped.map((d) => DROP_TEXT[d.why]))].join('。');
    await notify(
      'dropped',
      `${dropped.length} 件は、落とし終えたのを確かめられませんでした`,
      `${nameList(dropped.map((d) => d.name))}\n${whys}。「済み」にはしていません（ポップアップから、もう一度送れます）`,
    );
  }
}

// 設定の画面の「つながるか確かめる」
export async function checkJd(url: string): Promise<{ version: number } | { error: string }> {
  const c = checkJdUrl(url);
  if (!c.ok) return { error: c.error };
  if (!c.url) return { error: '接続先が空です（空のままなら、JD2 で落とし終えるのを待たずに済みにします）' };
  return pingJd(c.url).then(
    async (version) => {
      await withLog(() => browser.storage.local.remove('unwatched'));
      return { version };
    },
    () => ({
      error: 'つながりません。JD2 が動いているか、JD2 の詳細設定の「Deprecated Api」がオンか、接続先を確かめてください',
    }),
  );
}

// 書き出したファイルから読み込んだ済みの記録を合わせる（設定の画面から）。
// 中身はここでも確かめる（ページを通さずに届いた形でも、壊れた記録を入れないように）
export const importDone = (data: unknown) =>
  withLog(async () => {
    const parsed = parseDoneExport(data);
    if (!parsed) return { error: '済みの記録の形ではありません' };
    const { done, added, updated } = mergeDone(await getDone(), parsed.done);
    if (added || updated) await browser.storage.local.set({ done });
    const total = Object.keys(done).length;
    return parsed.invalid ? { added, updated, total, invalid: parsed.invalid } : { added, updated, total };
  });

// 済みでも閉じないタブ（履歴から開き直したタブ・送ったタブ）。そのタブが開いている間だけ有効。
// service worker が止まっても残るよう storage.session にも置き、すぐ効くようメモリにも持つ
const allowedTabs = new Set<TabId>();
let allowedLoaded = false;
async function loadAllowed(): Promise<void> {
  if (allowedLoaded) return;
  const { allowDone = [] } = (await browser.storage.session.get('allowDone')) as { allowDone?: TabId[] };
  for (const id of allowDone) allowedTabs.add(id);
  allowedLoaded = true;
}
export async function allowDone(...tabIds: TabId[]): Promise<void> {
  await loadAllowed();
  for (const id of tabIds) allowedTabs.add(id);
  await browser.storage.session.set({ allowDone: [...allowedTabs] });
}
export async function forgetAllowed(tabId: TabId): Promise<void> {
  await loadAllowed();
  if (!allowedTabs.delete(tabId)) return;
  await browser.storage.session.set({ allowDone: [...allowedTabs] });
}

// 履歴をたどって開いたタブか（戻る・進む、「閉じたタブを開く」(Ctrl+Shift+T)、ブラウザ起動時の復元）。
// どれも利用者がわざと開き直したものなので、済みでも閉じない。
// ページを読み込み直さずに中で移った時（フォルダをたどったなど）も、見ているタブが急に消えないように閉じない。
// - まだ読み込んでいない・休止中のタブ: 起動時に復元したまま開いていないタブか、前から開いていたタブ。閉じない
// - 読み込み中で行き先がまだ決まっていない: 新しく開いたものとして扱う
// - 読めない時（ページを読む権限がないなど）: 新しく開いたものとして扱う
// - 応えない時（ブラウザがスリープさせて凍っている・ページが固まっている）: 分からないので undefined
const ASK_TIMEOUT = 5_000;
async function openedFromHistory(tab: Tab): Promise<boolean | undefined> {
  if (tab.status === 'unloaded' || tab.discarded) return true;
  if (tab.pendingUrl) return false;
  if (tab.frozen) return undefined;
  const asked = browser.scripting
    .executeScript({
      target: { tabId: tab.id! },
      injectImmediately: true,
      func: () => {
        // Navigation API（Chrome 123 以降）は、戻るでキャッシュから出したページも数える
        interface Nav {
          currentEntry?: { key: string } | null;
          activation?: { navigationType?: string; entry?: { key: string } | null } | null;
        }
        const nav = (globalThis as { navigation?: Nav }).navigation;
        const a = nav?.activation;
        // 表に出た時と今とで履歴の位置が違えば、ページの中で移っている（URL の書き換えだけなら位置は同じ）
        if (a?.entry && nav?.currentEntry && a.entry.key !== nav.currentEntry.key) return true;
        if (a?.navigationType) return a.navigationType === 'traverse';
        return (
          (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'back_forward'
        );
      },
    })
    .then(
      (res) => res[0]?.result === true,
      () => false,
    );
  return within(ASK_TIMEOUT, asked);
}

// 済みのコンテンツのタブを閉じる。ピン留め・残すタブ・履歴をたどって開いたタブは閉じない。
// 応えないタブは、今回は閉じずに、次に整理する時にまた聞く（待ち続けると、処理の列ごと止まってしまうため）。
// onlyIds を渡すとその contentId だけ。
export async function closeDone(onlyIds: Set<string> | null = null): Promise<number> {
  const done = await getDone();
  await loadAllowed();
  const isTarget = (t: Tab) => {
    const id = contentIdFromUrl(tabUrl(t));
    return !!id && isDone(done, id) && (!onlyIds || onlyIds.has(id)) && !t.pinned && !allowedTabs.has(t.id!);
  };
  return inBatches((await browser.tabs.query({})).filter(isTarget), async (batch) => {
    const asked = await Promise.all(batch.map(openedFromHistory));
    const keep = batch.filter((_, i) => asked[i]);
    if (keep.length) await allowDone(...keep.map((t) => t.id!)); // このタブを開いている間は、もう聞かない
    const fresh = batch.filter((_, i) => asked[i] === false);
    return closeBatch(fresh, 'done', (now, still) => now.filter((t) => still(t) && isTarget(t)));
  });
}
