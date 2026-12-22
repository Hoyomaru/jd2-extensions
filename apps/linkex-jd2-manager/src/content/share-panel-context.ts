/** パネルの部品どうしで使う、共通の道具 */
export interface PanelContext {
  token: string;
  q: <T extends HTMLElement = HTMLElement>(sel: string) => T;
  setStatus: (text: string, kind?: '' | 'ok' | 'ng') => void;
  /** ボタンを押している間は無効にして、失敗はパネルに出す */
  busy: (button: HTMLButtonElement, fn: () => Promise<void>) => Promise<void>;
}
