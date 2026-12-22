/** 共有ページのパネル（share-page.ts）の見た目：アイコンと Shadow DOM の中の CSS */
export const LOGO = `<svg viewBox="0 0 128 128" aria-hidden="true"><defs><linearGradient id="lm-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2ab880"/><stop offset="1" stop-color="#168258"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#lm-g)"/><g fill="#fff"><rect x="54" y="20" width="20" height="46"/><polygon points="30,58 98,58 64,94"/><rect x="28" y="100" width="72" height="12" rx="6"/></g></svg>`;

export const ICON_MINUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9" /></svg>';
export const ICON_PLUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" /></svg>';

export const STYLE = `
:host { all: initial; }
[hidden] { display: none !important; }
* { box-sizing: border-box; }
.panel {
  /* src/ui/style.css の共通の土台と同じ値。変えるときはそろえる */
  --bg: #ffffff; --soft: #eef1f4; --text: #1d2228; --muted: #5d6874; --border: #dde1e6;
  --ok: #276b2b; --ok-soft: #e4f1e5; --warn: #8f5400; --warn-soft: #fcf0da;
  --danger: #c0392b; --danger-soft: #fbe8e6; --info: #1f63a8; --info-soft: #e5eef8;
  --accent: #0b7a5c; --accent-hover: #096a50; --accent-strong: #0a6b51; --accent-soft: #e0f2eb; --on-accent: #ffffff;
  position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
  width: 340px; max-width: calc(100vw - 32px);
  font: 13px/1.5 'Segoe UI', 'Yu Gothic UI', 'Meiryo', system-ui, sans-serif; font-variant-numeric: tabular-nums;
  color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 14px;
  box-shadow: 0 12px 32px rgba(16,24,32,.16), 0 2px 6px rgba(16,24,32,.06); overflow: hidden;
  display: flex; flex-direction: column; max-height: calc(100vh - 32px);
}
@media (prefers-color-scheme: dark) {
  .panel {
    --bg: #1e2227; --soft: #262b31; --text: #e6e9ed; --muted: #9ca6b1; --border: #333a42;
    --ok: #74c47a; --ok-soft: #1c3320; --warn: #e8ad52; --warn-soft: #3a2d16;
    --danger: #f0827a; --danger-soft: #3d2323; --info: #74aef0; --info-soft: #1c2c40;
    --accent: #2fb57f; --accent-hover: #4cc794; --accent-strong: #6fd8aa; --accent-soft: #17362a; --on-accent: #0d1512;
    box-shadow: 0 12px 32px rgba(0,0,0,.5);
  }
}
.head { display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 12px; border-bottom: 1px solid var(--border); }
.logo { width: 20px; height: 20px; flex: none; display: block; }
.logo svg { width: 100%; height: 100%; display: block; }
.title { font-weight: 700; flex: 1; white-space: nowrap; }
.pill { display: inline-flex; align-items: center; gap: 5px; padding: 1px 9px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--soft); color: var(--muted); white-space: nowrap; }
.pill::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.pill.running { background: var(--info-soft); color: var(--info); }
.pill.waiting { background: var(--warn-soft); color: var(--warn); }
.pill.error { background: var(--danger-soft); color: var(--danger); }
.body { padding: 12px; display: flex; flex-direction: column; gap: 10px; overflow: auto; min-height: 0; }
.body > * { flex-shrink: 0; }

/* 小さくしたとき */
.panel.collapsed { width: auto; border-radius: 999px; }
.panel.collapsed .head { border-bottom: 0; padding: 5px 5px 5px 8px; }
.panel.collapsed .title, .panel.collapsed .pill { display: none; }
.mini { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.mini .ring { width: 16px; height: 16px; border-radius: 50%; background: conic-gradient(var(--accent) var(--p, 0%), var(--border) 0); -webkit-mask: radial-gradient(circle, transparent 4.5px, #000 5px); mask: radial-gradient(circle, transparent 4.5px, #000 5px); }

button {
  font: inherit; font-weight: 600; min-height: 32px; padding: 5px 12px; border-radius: 8px; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border: 1px solid var(--border); background: var(--bg); color: var(--text);
}
button:hover:not(:disabled) { border-color: var(--accent); }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
button.primary:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); }
button.primary:disabled { opacity: 1; background: var(--accent-soft); border-color: transparent; color: var(--accent-strong); }
input[type="checkbox"] { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); }
button.icon { padding: 0; min-height: 0; width: 28px; height: 28px; background: transparent; border-color: transparent; color: var(--muted); border-radius: 6px; }
button.icon svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
button.icon:hover:not(:disabled) { background: var(--soft); border-color: var(--border); color: var(--text); }
button.link { border: 0; background: transparent; color: var(--muted); padding: 2px 0; min-height: 28px; font-weight: 500; }
button.link:hover:not(:disabled) { color: var(--text); text-decoration: underline; }
button[data-icon]::before { content: ""; display: inline-block; width: 9px; height: 9px; margin-right: 6px; vertical-align: -0.5px; background: currentColor; }
button[data-icon="play"]::before { clip-path: polygon(10% 0, 100% 50%, 10% 100%); }
button[data-icon="pause"]::before { clip-path: polygon(0 0, 35% 0, 35% 100%, 0 100%, 0 0, 65% 0, 100% 0, 100% 100%, 65% 100%, 65% 0); }

.share { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 8px 10px; border-radius: 10px; background: var(--info-soft); }
.share .label { font-size: 11px; color: var(--muted); font-weight: 600; }
.share .value { font-weight: 700; font-variant-numeric: tabular-nums; }
.actions { display: grid; grid-template-columns: 1.4fr 1fr; gap: 6px; }
.folder { display: grid; gap: 6px; }
.folder[hidden] { display: none; }
.folder-line .value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.check { display: flex; align-items: center; gap: 6px; color: var(--muted); cursor: pointer; font-size: 12px; }
.status { color: var(--muted); white-space: pre-wrap; font-size: 12px; }
.status:empty { display: none; }
.status.ok { color: var(--ok); }
.status.ng { color: var(--danger); }

/* このリンクの進み具合 */
.progress { padding: 10px; background: var(--soft); border-radius: 10px; }
.p-top { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }
.p-pct { font-size: 26px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; letter-spacing: -0.5px; }
.p-pct small { font-size: 13px; color: var(--muted); font-weight: 600; margin-left: 1px; }
.p-side { text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; }
.p-side .p-count { font-weight: 600; }
.p-side .p-bytes { color: var(--muted); }
.meter { height: 6px; background: var(--border); border-radius: 3px; overflow: hidden; margin-top: 8px; }
.meter > div { height: 100%; background: var(--accent); transition: width .4s; }
@media (prefers-reduced-motion: reduce) {
  .meter > div { transition: none; }
}
.tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; margin-top: 8px; }
.tile { background: var(--bg); border-radius: 7px; padding: 4px 7px; display: flex; flex-direction: column; min-width: 0; }
.tile .label { color: var(--muted); font-size: 11px; }
.tile .value { font-weight: 600; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.counts { display: flex; gap: 2px 10px; flex-wrap: wrap; margin-top: 8px; font-size: 12px; color: var(--muted); }
.counts span { display: inline-flex; align-items: center; gap: 4px; font-variant-numeric: tabular-nums; }
.counts span::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.counts b { color: var(--text); font-weight: 600; }
.counts .c-active { color: var(--info); }
.counts .c-done { color: var(--ok); }
.counts .c-error { color: var(--danger); }

.foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.watch-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
.watch-row button[data-act="watch"] { min-height: 28px; padding: 3px 10px; font-size: 12px; }
.watch-on { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; border-radius: 999px; background: var(--info-soft); color: var(--info); font-weight: 600; }
.watch-on::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.foot button[data-act="toggle"] { min-height: 30px; padding: 3px 12px; font-size: 12px; }

/* 選んで追加 */
.pick-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.pick-count { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.list { max-height: min(300px, 45vh); overflow: auto; border: 1px solid var(--border); border-radius: 10px; padding: 0 8px; }
.item { display: flex; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--border); align-items: flex-start; cursor: pointer; content-visibility: auto; contain-intrinsic-size: auto 44px; }
.item:last-child { border-bottom: 0; }
.item.queued { cursor: default; opacity: .65; }
.item .name { flex: 1; min-width: 0; word-break: break-all; font-size: 12px; }
.item .sub { color: var(--muted); font-size: 11px; }
.item .tag { color: var(--info); font-size: 11px; }
.item .tag:empty { display: none; }
.item .tag.ng { color: var(--danger); }
.item .size { color: var(--muted); white-space: nowrap; font-size: 11px; font-variant-numeric: tabular-nums; }
.search { width: 100%; font: inherit; font-size: 12px; min-height: 32px; padding: 5px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text); }
.search::placeholder { color: var(--muted); }
.list-empty { color: var(--muted); font-size: 12px; padding: 10px 0; text-align: center; }
.item.done .tag { color: var(--ok); }
.filters { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; }
.chip { min-height: 26px; padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 600; color: var(--muted); }
.chip.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-strong); }
.chip .n { margin-left: 4px; font-weight: 500; font-variant-numeric: tabular-nums; }
.min-size { margin-left: auto; font: inherit; font-size: 11px; min-height: 26px; padding: 2px 6px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text); }
.pick-actions { display: flex; gap: 6px; }
.pick-actions .primary { flex: 1; }
`;
