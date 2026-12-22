// ページの中のリンクと文字を拾う（右クリックメニューと、ポップアップの「このページから集める」）。

/**
 * ページの中で動く（executeScript の func に渡す）。文字列にして送られるので、関数の外の変数を使わない。
 * リンク先と文字を 1 行ずつ返す。Gofile の URL かどうかは、受け取った側で見分ける。
 * - 省略: 選択範囲のリンク先と文字。選択範囲がなければページ全体のリンク先
 * - 'selection': 選択範囲だけ。なければ空（入力欄の中の選択などは、選択範囲として読めない）
 * - 'page': ページ全体のリンク先と、画面に見えている文字
 */
export function collectLinks(mode?: 'selection' | 'page'): string {
  const sel = getSelection();
  const lines: string[] = [];
  if (mode !== 'page' && sel?.rangeCount && !sel.isCollapsed) {
    for (let i = 0; i < sel.rangeCount; i++) {
      for (const a of sel.getRangeAt(i).cloneContents().querySelectorAll<HTMLAnchorElement>('a[href]')) lines.push(a.href);
    }
    // 範囲の中に部分的に入ったリンク（リンクの文字の途中から選んだ時）
    for (let i = 0; i < sel.rangeCount; i++) {
      const node = sel.getRangeAt(i).commonAncestorContainer;
      const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
      const a = el?.closest<HTMLAnchorElement>('a[href]');
      if (a) lines.push(a.href);
    }
    lines.push(sel.toString());
  } else if (mode !== 'selection') {
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')) lines.push(a.href);
    // biome-ignore lint/performance/useDomNodeTextContent: 画面に見えている文字だけから拾うため（隠れた要素の中は拾わない）
    if (mode === 'page') lines.push(document.body?.innerText ?? '');
  }
  return lines.join('\n');
}
