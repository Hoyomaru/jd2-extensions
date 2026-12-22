/**
 * 固定タブ・共有ページの中（MAIN world）で動く処理の一覧。
 * ビルドした linkex-page.js を Service Worker がページに入れ（background/linkex-page-call.ts）、名前で呼ぶ。
 * 裏の埋め込みページ（drive-frame.ts）は、同じ関数を普通に import して使う。
 * どの関数も、トークンやログイン情報の値を返さないこと。
 */
import {
  linkexBridgeCall,
  linkexBridgeCancelWalk,
  linkexBridgeWalkShare,
  linkexImportAccounts,
  linkexReadAccounts,
  linkexSwitchAccount,
  linkexWalkProgress,
} from '../background/linkex-bridge';

const functions = {
  call: linkexBridgeCall,
  walk: linkexBridgeWalkShare,
  walkProgress: linkexWalkProgress,
  cancelWalk: linkexBridgeCancelWalk,
  readAccounts: linkexReadAccounts,
  switchAccount: linkexSwitchAccount,
  importAccounts: linkexImportAccounts,
};
export type LinkexPageFunctions = typeof functions;

/** window に置く入れ物。mark は、入れた Service Worker の印（最初に呼んだときに付く） */
export interface LinkexPage {
  functions: LinkexPageFunctions;
  mark?: string;
}

/** 関数の一覧を window に置く（entrypoints/linkex-page.ts から呼ぶ）。前に入れたものがあれば入れ替え、印は付け直しになる */
export function installLinkexPage(): void {
  (window as unknown as { __linkexJd2Page?: LinkexPage }).__linkexJd2Page = { functions };
}
