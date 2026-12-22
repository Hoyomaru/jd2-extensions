import type { LinkexPage, LinkexPageFunctions } from '../content/linkex-page';

/**
 * タブのページの中（MAIN world）に入れた linkex-page.js の関数を、名前で呼ぶ。
 * まだ入っていなければ入れてから呼ぶ。
 */
const PAGE_FILE = 'linkex-page.js';

/**
 * この Service Worker の印。拡張機能を更新・再読み込みした後も、開いたままのページには前の版の関数が残っているので、
 * 自分が入れたもの（印が同じもの）だけを使い、違えば入れ直す
 */
const MARK = crypto.randomUUID();

type Reply = { missing: true } | { missing?: undefined; value: unknown };

/** ページの中で動く。文字列にして送られるので、外の変数や関数は使えない */
async function invoke(mark: string, name: string, args: unknown[], justInstalled: boolean): Promise<Reply> {
  const page = (window as unknown as { __linkexJd2Page?: LinkexPage }).__linkexJd2Page;
  if (page && justInstalled) page.mark ??= mark;
  if (page?.mark !== mark) return { missing: true };
  const fn = page.functions[name as keyof LinkexPageFunctions] as (...a: unknown[]) => unknown;
  return { value: await fn(...args) };
}

/**
 * ページの関数を1つ呼ぶ。ページから返事がなければ（途中で読み込み直されたなど）null。
 *
 * 入れるのと呼び直すのは、最初に返事をしたページ（documentId）にだけ行う。その間に読み込み直されていたら、
 * 新しいページでは動かさずに失敗する。
 * signal: 呼んだ側があきらめたら止める。止めた後は、まだ送っていない頼みを送らない
 * （どちらも、呼んだ側が失敗とみなした保存を後から送って、二重に保存しないため）
 */
export async function callLinkexPage<K extends keyof LinkexPageFunctions>(
  tabId: number,
  name: K,
  args: Parameters<LinkexPageFunctions[K]>,
  signal?: AbortSignal,
): Promise<{ value: Awaited<ReturnType<LinkexPageFunctions[K]>> } | null> {
  const run = async (target: chrome.scripting.InjectionTarget, justInstalled: boolean) => {
    signal?.throwIfAborted();
    const [injection] = await chrome.scripting.executeScript({
      target,
      world: 'MAIN',
      func: invoke,
      args: [MARK, name, args, justInstalled],
    });
    return { reply: injection?.result as Reply | null | undefined, documentId: injection?.documentId };
  };

  let { reply, documentId } = await run({ tabId }, false);
  if (reply?.missing) {
    if (!documentId) return null;
    const target = { tabId, documentIds: [documentId] };
    signal?.throwIfAborted();
    await chrome.scripting.executeScript({ target, world: 'MAIN', files: [PAGE_FILE] });
    ({ reply } = await run(target, true));
  }
  if (!reply || reply.missing) return null;
  return { value: reply.value as Awaited<ReturnType<LinkexPageFunctions[K]>> };
}
