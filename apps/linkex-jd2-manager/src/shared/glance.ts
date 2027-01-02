/**
 * 大きい記録（キュー・見張りの一覧）の要約を storage.session に置いておき、Service Worker が起きるたび
 * （止まっている間も1分ごと）に、記録の全体を読まずに済ませる。
 *
 * 要約は速くするためだけのもの。正しいのはいつも storage.local の記録のほうで、次のように見分ける。
 * - 記録を書くときは、毎回新しい印（newRev）を、記録と同じ1回の set で書く
 * - 要約には、どの印の記録から作ったかを添える。印が今の記録と違えば使わない
 * だから、保存の途中で止まった・要約を書けなかった・書き込みが前後したときは、印が合わないだけで済む（全体を読み直す）。
 *
 * session は、拡張機能の更新・読み込み直しと、ブラウザを閉じたときに消える。印を知らない前の版が記録を書いても、
 * その前に作った要約は残っていない
 */

/** 記録の印。前の版が書いたままの記録には無い（null） */
export type Rev = string | null;

export const newRev = (): string => crypto.randomUUID();

/** storage.local から読んだ値を、印にする */
export const revFrom = (stored: unknown): Rev => (stored as string | undefined) ?? null;

export function createGlance<T>(
  /** 要約を置く storage.session のキー */
  key: string,
  /** 記録の印を置く storage.local のキー */
  revKey: string,
) {
  /** 起きてから最後に置いた要約の印（まだ置いていなければ undefined） */
  let kept: Rev | undefined;
  return {
    /** 今の記録に合う要約。無い・合わない・読めないなら null（記録の全体を読む） */
    async read(): Promise<T | null> {
      try {
        const [session, local] = await Promise.all([chrome.storage.session.get(key), chrome.storage.local.get(revKey)]);
        const glance = session[key] as { rev: Rev; value: T } | undefined;
        return glance && glance.rev === revFrom(local[revKey]) ? glance.value : null;
      } catch {
        return null;
      }
    },
    /** rev の記録から作った要約を置く（待たない。置けなくても、次に起きたときに全体を読むだけ） */
    keep(rev: Rev, make: () => T): void {
      if (kept === rev) return;
      kept = rev;
      void (async () => chrome.storage.session.set({ [key]: { rev, value: make() } }))().catch(() => {
        if (kept === rev) kept = undefined;
      });
    },
  };
}
