import { send } from '../shared/messages';
import type { EngineState, QueueItem } from '../shared/queue';
import { engineView } from '../ui/live';
import { bytesText, countChips, countText, etaText, leftText, overviewOf, percentHtml, setBar, speedText } from '../ui/summary';
import type { PanelContext } from './share-panel-context';

/** 全体の状態（実行中・停止中）と、このリンクの進み具合 */
export function setupStatus(
  { token, q, busy }: PanelContext,
  isCollapsed: () => boolean,
): { setEngine: (engine: EngineState | undefined) => void; setQueue: (all: QueueItem[]) => void; dispose: () => void } {
  const mini = q<HTMLSpanElement>('.head .mini');
  // ---------- 全体の状態（実行中・停止中） ----------
  let engine: EngineState | undefined;
  const toggleButton = q<HTMLButtonElement>('[data-act="toggle"]');
  const renderEngine = () => {
    const view = engineView(engine, mine);
    const pill = q('.engine-pill');
    pill.textContent = view.pill;
    pill.className = `pill engine-pill ${view.tone}`;
    pill.title = view.message;
    toggleButton.textContent = view.paused ? '開始' : '一時停止';
    toggleButton.dataset.icon = view.paused ? 'play' : 'pause';
    toggleButton.className = view.paused ? 'primary' : '';
  };
  toggleButton.addEventListener('click', () =>
    busy(toggleButton, async () => {
      const res = await send({ type: engine?.paused === false ? 'queue.pause' : 'queue.start' });
      if (!res.ok) throw new Error(res.error);
    }),
  );

  // ---------- このリンクの進み具合 ----------
  let mine: QueueItem[] = [];
  /** JD2から取った今の進み具合（jdId → 取得済みバイト・速度） */
  let live = new Map<string, { completed: number; speed: number }>();

  const renderProgress = () => {
    const box = q<HTMLDivElement>('.progress');
    box.hidden = mine.length === 0;
    toggleButton.hidden = mine.length === 0;
    if (mine.length === 0) {
      q('.mini-text').textContent = '';
      mini.hidden = true;
      return;
    }
    const s = overviewOf(mine, live);
    q('.p-pct').innerHTML = percentHtml(s);
    q('.p-count').textContent = countText(s);
    q('.p-bytes').textContent = bytesText(s);
    setBar(q('.p-bar'), s.pct, 'この共有の進み具合');

    const busyNow = s.counts.active + s.counts.waiting > 0;
    q('.tiles').hidden = !busyNow;
    q('.t-speed').textContent = speedText(s);
    q('.t-left').textContent = leftText(s);
    q('.t-eta').textContent = etaText(s);
    q('.counts').replaceChildren(...countChips(s.counts));

    q('.mini-text').textContent = `${Math.floor(s.pct)}%・${s.counts.done}/${s.target}`;
    q<HTMLSpanElement>('.ring').style.setProperty('--p', `${s.pct}%`);
    mini.hidden = !isCollapsed();
  };

  const setQueue = (all: QueueItem[]) => {
    mine = all.filter((i) => i.shareToken === token);
    renderProgress();
    // 一時停止中の文（JD2 に渡した件数）は、このリンクの件から数える
    renderEngine();
  };

  // ダウンロード中のファイルがあり、ページが見えているときだけ、JD2に速度を聞きに行く
  const speedTimer = setInterval(async () => {
    if (document.visibilityState !== 'visible' || !mine.some((i) => i.state === 'downloading')) {
      if (live.size) {
        live = new Map();
        renderProgress();
      }
      return;
    }
    const res = await send({ type: 'jd.active' });
    live = new Map(res.ok ? res.data.active.map((a) => [a.jdId, { completed: a.completedLength, speed: a.downloadSpeed }]) : []);
    renderProgress();
  }, 1500);

  return {
    setEngine: (next) => {
      engine = next;
      renderEngine();
    },
    setQueue,
    dispose: () => clearInterval(speedTimer),
  };
}
