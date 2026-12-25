// 拡張機能のフォルダが新しい版に入れ替わったら、自分で読み込み直す（「再読み込み」を押さなくてよいように）。
// 決まり（いつ・何を確かめるか）は linkex-jd2-manager と共通の packages/jd2-common/src/self-update.ts。ここは chrome API につなぐだけ。
// 記録は storage.local の selfUpdate（書くのはここだけ）。
import { createSelfUpdate, type SelfUpdateRecord } from '../../../../packages/jd2-common/src/self-update.ts';
import { browser } from 'wxt/browser';
import { isReplying } from './messages';
import { notify } from './notify';
import { getQueueStatus } from './queue';
import { getScanState } from './scan';
import { isResending } from './send';

export const SELF_UPDATE_ALARM = 'selfUpdate';
export const SELF_UPDATE_MINUTES = 5;
const KEY = 'selfUpdate';

// 読み込み直すと途中で切れるもの：頼みへの返事・一括整理・未送信の送り直し・待ち行列（読み込み直すと一時停止になる）・
// 開いているポップアップと設定の画面（閉じてしまう）
async function busy(): Promise<boolean> {
  if (isReplying() || getScanState() || isResending()) return true;
  const [pages, queue] = await Promise.all([
    browser.runtime.getContexts({ contextTypes: ['POPUP', 'TAB'] }),
    browser.tabs.query({}).then(getQueueStatus),
  ]);
  return pages.length > 0 || (queue.remaining > 0 && !queue.paused);
}

export const checkSelfUpdate = createSelfUpdate({
  loaded: () => browser.runtime.getManifest().version,
  read: (path) =>
    fetch(`${browser.runtime.getURL('/')}${path.replace(/^\//, '')}`, { cache: 'no-store' }).then(
      (r) => (r.ok ? r.text() : null),
      () => null,
    ),
  busy,
  load: async () => ((await browser.storage.local.get(KEY)) as { selfUpdate?: SelfUpdateRecord })[KEY],
  save: (record) => browser.storage.local.set({ [KEY]: record }),
  notice: (version) =>
    notify(
      'update',
      `新しい版（${version}）が入りました`,
      '今の作業が終わり、ポップアップと設定の画面が閉じていれば、自動で切り替わります',
    ),
  reload: async () => browser.runtime.reload(),
});
