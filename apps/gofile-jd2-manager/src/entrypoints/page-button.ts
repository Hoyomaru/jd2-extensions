// JD2 の対応サイトのページの右下に出す、送るボタン。background（src/background/button.ts）が、許可されたサイトの
// JD2 が中身を読めるページにだけ入れる。ビルドすると page-button.js になる。
// 何を送るか・前に送ったかは background がタブの URL で決めるので、ここは押されたことを伝えて、結果を見せるだけ。
import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import type { ButtonState } from '@/background/button';
import { type SendListReply, sendListText } from '@/utils/cnl';

const ID = 'jd2-link-manager-button';
const AGAIN_MS = 5_000;
const RESULT_MS = 6_000;

const CSS = `
  .box { display: flex; align-items: stretch; max-width: min(360px, calc(100vw - 32px)); border-radius: 10px; overflow: hidden;
    background: #2563eb; color: #fff; box-shadow: 0 2px 10px rgba(0, 0, 0, .35); font: 600 13px/1.45 system-ui, sans-serif; }
  .box[data-tone='ok'] { background: #276b2b; }
  .box[data-tone='sent'] { background: #46505b; }
  .box[data-tone='warn'] { background: #8f5400; }
  .box[data-tone='error'] { background: #b03226; }
  button { font: inherit; color: inherit; background: none; border: 0; margin: 0; cursor: pointer; text-align: left; }
  button:hover { background: rgba(255, 255, 255, .14); }
  button:focus-visible { outline: 2px solid #fff; outline-offset: -3px; }
  .send { padding: 9px 6px 9px 14px; min-height: 38px; overflow-wrap: anywhere; }
  .send:disabled { cursor: default; }
  .hide { padding: 0 10px; opacity: .75; font-weight: 400; }
  .hide:hover { opacity: 1; }
  @media print { .box { display: none; } }
`;

type Tone = '' | 'ok' | 'sent' | 'warn' | 'error';

function createButton(): { refresh: () => void } {
  document.getElementById(ID)?.remove(); // 拡張機能が新しくなる前のボタンが残っていれば、置き換える
  const host = document.createElement('div');
  host.id = ID;
  host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;';
  // closed：ページのスクリプトから中のボタンに触れないように
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  root.adoptedStyleSheets = [sheet];
  const box = document.createElement('div');
  box.className = 'box';
  const send = document.createElement('button');
  send.type = 'button';
  send.className = 'send';
  send.setAttribute('aria-live', 'polite');
  const hide = document.createElement('button');
  hide.type = 'button';
  hide.className = 'hide';
  hide.textContent = '×';
  box.append(send, hide);
  root.append(box);

  let state: ButtonState | null = null;
  let busy = false;
  // もう一度押すと何をするか（前に送ったものを送る・このサイトでは出さない）
  let armed: 'again' | 'hide' | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const show = (text: string, tone: Tone) => {
    send.textContent = text;
    box.dataset.tone = tone;
  };
  const idle = () => {
    clearTimeout(timer);
    armed = null;
    if (state?.sent) show(`JD2 へ送信済み（${state.sent}）`, 'sent');
    else show('JD2 へ送る', '');
  };
  const later = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), ms);
  };
  const ask = async <T>(msg: Record<string, unknown>): Promise<T | undefined> => {
    try {
      return (await browser.runtime.sendMessage(msg)) as T;
    } catch {
      return undefined;
    }
  };

  // 今のページの様子に合わせる。対応していないページに移っていたら消す
  async function refresh(): Promise<void> {
    if (busy) return;
    const next = await ask<ButtonState | null>({ type: 'buttonState' });
    if (busy) return;
    state = next ?? null;
    if (!state) {
      host.remove();
      return;
    }
    hide.title = `${state.site} ではこのボタンを出さない`;
    hide.setAttribute('aria-label', hide.title);
    idle();
    if (!host.isConnected) document.documentElement.append(host);
  }

  // ページのスクリプトが押したことにするのは受け付けない（isTrusted）
  send.addEventListener('click', async (e) => {
    if (!e.isTrusted || busy) return;
    if (armed === 'hide') return idle();
    const again = armed === 'again';
    clearTimeout(timer);
    armed = null;
    busy = true;
    send.disabled = true;
    show('JD2 へ送っています…', '');
    const r = await ask<SendListReply>({ type: 'buttonSend', again });
    busy = false;
    send.disabled = false;
    if (!r) show('送れませんでした。ページを読み込み直してから、もう一度押してください', 'error');
    else if ('ask' in r) {
      armed = 'again';
      show('前に送っています。もう一度押すと送ります', 'warn');
      return later(AGAIN_MS);
    } else show(sendListText(r), 'error' in r ? 'error' : r.queued ? 'warn' : 'ok');
    later(RESULT_MS);
  });

  hide.addEventListener('click', async (e) => {
    if (!e.isTrusted || busy || !state) return;
    if (armed !== 'hide') {
      armed = 'hide';
      show(`もう一度 × を押すと、${state.site} では出しません`, 'warn');
      return later(AGAIN_MS);
    }
    host.remove();
    clearTimeout(timer);
    await ask({ type: 'buttonHide' });
  });

  // ページの中で URL だけが変わった時（読み込み直さずに別のアルバムへ移った時など）
  (window as { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', () => later(300));
  void refresh();
  return { refresh: () => void refresh() };
}

declare global {
  // 同じページに 2 度入れられた時のための、出してあるボタン（ページのスクリプトからは見えない）
  var jd2LinkManagerButton: { refresh: () => void } | undefined;
}

export default defineUnlistedScript(() => {
  if (globalThis.jd2LinkManagerButton) globalThis.jd2LinkManagerButton.refresh();
  else globalThis.jd2LinkManagerButton = createButton();
});
