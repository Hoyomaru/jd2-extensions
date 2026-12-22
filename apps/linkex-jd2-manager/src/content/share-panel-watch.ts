import { send } from '../shared/messages';
import { normalizeWatches } from '../shared/share-watch';
import type { PanelContext } from './share-panel-context';

/** 新着を見張る（見張っていれば「見張り中」と、専用ページの見張りタブへの入口を出す） */
export function setupWatch({ token, q, setStatus, busy }: PanelContext): { setWatches: (stored: unknown) => void } {
  const button = q<HTMLButtonElement>('[data-act="watch"]');
  const on = q<HTMLSpanElement>('.watch-on');
  const open = q<HTMLButtonElement>('[data-act="watch-open"]');
  button.addEventListener('click', () =>
    busy(button, async () => {
      button.textContent = '読み込み中…';
      setStatus('共有の今の中身を読み込んでいます（基準にします）…');
      try {
        const res = await send({ type: 'watch.add', text: token });
        if (!res.ok) throw new Error(res.error);
        const r = res.data;
        if (r.failed.length) throw new Error(r.failed[0].error);
        if (r.added.length) {
          setStatus(`見張りに足しました（今ある ${r.added[0].files}件を基準に、これから足されたファイルを扱います）`, 'ok');
        } else {
          setStatus('もう見張っています', 'ok');
        }
      } finally {
        button.textContent = '新着を見張る';
      }
    }),
  );
  open.addEventListener('click', () => {
    void send({ type: 'dashboard.open', tab: 'watch' });
  });
  return {
    setWatches: (stored) => {
      const watched = normalizeWatches(stored).some((w) => w.token === token);
      button.hidden = watched;
      on.hidden = !watched;
      open.hidden = !watched;
    },
  };
}
