/**
 * 拡張機能の裏のページ（画面には出ない）。Linkex のドライブを iframe で埋め込み、
 * Service Worker からの頼みを iframe の中のスクリプト（content/drive-frame.ts）へ取り次ぐ。
 * 固定タブの代わりに、ページ自身に署名とログイン情報を付けさせるための場所。
 */
import { FRAME_RELOADED } from '../shared/linkex-transient';
import { fromExtensionContext } from '../shared/message-guard';
import { WALK_TIMEOUT_MS } from '../shared/walk';

const FRAME_ORIGIN = 'https://www.linkex.io';
const DRIVE_URL = `${FRAME_ORIGIN}/drive/all`;

/**
 * 埋め込みを作る。読み直すときも src を変えずに作り直す
 * （src を変えるだけだと、古いページが消えるまでのあいだ古いページが頼みを受けてしまい、
 * 準備の確認に「できた」と答えた直後に、頼んだ呼び出しごと消えるため）
 */
function makeFrame(): HTMLIFrameElement {
  const frame = document.createElement('iframe');
  // ページが一番上の画面を移そうとしても（埋め込み除けなど）、このページごと移されないようにする
  // 誰も見ない裏のページなので、ポップアップ・ダイアログ（alert・confirm）は許さない
  // （許すと、ページが出した確認ダイアログが閉じられないまま、その後の処理を止めかねない）
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
  frame.src = DRIVE_URL;
  document.body.append(frame);
  return frame;
}

let iframe = makeFrame();

let nextId = 1;
/**
 * 返事を待っている呼び出し（ID → 返事を返す関数と、捨ててよい時刻）。Service Worker は時間切れで諦めるので、
 * 埋め込みから返事が来ないまま残ったものは捨てる（残し続けると、長く動かすほど溜まる）。
 * Service Worker がまだ待っているうちに捨てると、読めているのに失敗になるので、その時間切れより長く残す
 */
const pending = new Map<number, { resolve: (result: unknown) => void; dropAt: number }>();
/** ふつうの頼み（Service Worker の時間切れは長くても30秒） */
const PENDING_MAX_MS = 5 * 60_000;
/** 共有の読み取り */
const PENDING_WALK_MAX_MS = WALK_TIMEOUT_MS + 60_000;

function dropStale(now: number): void {
  for (const [id, p] of pending) {
    if (now < p.dropAt) continue;
    p.resolve(undefined);
    pending.delete(id);
  }
}

const self = { id: chrome.runtime.id, pageOrigin: chrome.runtime.getURL('') };

window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.origin !== FRAME_ORIGIN || ev.source !== iframe.contentWindow) return;
  const msg = ev.data as { __linkexJd2?: string; id?: number; result?: unknown } | null;
  if (msg?.__linkexJd2 !== 'res' || typeof msg.id !== 'number') return;
  pending.get(msg.id)?.resolve(msg.result);
  pending.delete(msg.id);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // ほかの画面から Service Worker 宛てに送られたメッセージも届くので、自分宛てのものだけ扱う
  if (message?.target !== 'linkex-frame') return false;
  // 頼むのは Service Worker だけ。タブや埋め込みの中のコンテンツスクリプトからの頼みは受けない
  if (!fromExtensionContext(sender, self)) return false;
  if (message.kind === 'reload') {
    // 返事を待っている呼び出しは、作り直しで切れたと返す（Service Worker 側で返事がなかったのと同じに扱う）
    for (const p of pending.values()) p.resolve({ ok: false, error: FRAME_RELOADED });
    pending.clear();
    iframe.remove();
    iframe = makeFrame();
    sendResponse({ ok: true });
    return false;
  }
  // 作り直した直後は iframe の中がまだ空のページ（拡張機能と同じ出どころ）なので、
  // Linkex 宛ての postMessage は例外にならず、エラーを記録して捨てられるだけになる。
  // そのときは送らずに、すぐ「返事なし」を返す
  // （Service Worker 側は、準備の確認ならやり直し、呼び出しなら固定タブで続ける。頼みは送っていないので二重にならない）
  if (!frameShowsLinkex()) {
    sendResponse(undefined);
    return false;
  }
  const now = Date.now();
  dropStale(now);
  const id = nextId++;
  const keepMs = message.body?.kind === 'walk' ? PENDING_WALK_MAX_MS : PENDING_MAX_MS;
  pending.set(id, { resolve: sendResponse, dropAt: now + keepMs });
  iframe.contentWindow?.postMessage({ __linkexJd2: 'req', id, body: message.body }, FRAME_ORIGIN);
  return true; // 非同期で応答する（返事がなければ Service Worker 側の時間切れで諦める）
});

/**
 * iframe の中が Linkex のページになっているか。
 * 中身がまだ空のページなら拡張機能と同じ出どころなので場所を読めるが、
 * Linkex のページになっていれば出どころが違うので、読もうとすると例外になる
 */
function frameShowsLinkex(): boolean {
  const win = iframe.contentWindow;
  if (!win) return false;
  try {
    return win.location.origin === FRAME_ORIGIN;
  } catch {
    return true;
  }
}
