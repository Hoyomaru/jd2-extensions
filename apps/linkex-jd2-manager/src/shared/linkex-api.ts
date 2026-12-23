import { bindLinkexApi } from './linkex-endpoints';
import { send, type LinkexEnvelope } from './messages';

/** 画面側から Linkex API を呼ぶための薄いラッパー。応答のキーは camelCase */
async function call<T>(method: 'get' | 'post', path: string, payload?: unknown): Promise<T> {
  const res = await send({
    type: 'linkex.call',
    method,
    path,
    ...(method === 'get' ? { params: payload } : { data: payload }),
    noNewTab: true,
  });
  if (!res.ok) throw new Error(res.error);
  // linkex.call は Linkex の応答をそのまま返すので、形はここで決める
  const env = res.data as LinkexEnvelope<T> | null;
  if (env && typeof env === 'object' && 'code' in env && env.code !== 0) {
    throw new Error(`Linkex: ${env.message} (code ${env.code})`);
  }
  return (env as LinkexEnvelope<T>).data;
}

export type { Traffic, Usage } from './linkex-endpoints';

/**
 * 表示のためだけに呼ぶ Linkex API（容量・転送量など）。
 * 裏の埋め込みページが使えないときも固定タブを新しく開かず、開いているドライブのタブが無ければ失敗にする
 */
export const linkexPeek = bindLinkexApi(call);

export { formatBytes } from './files';
