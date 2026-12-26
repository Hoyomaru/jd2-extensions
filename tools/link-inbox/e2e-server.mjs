// 2 つの拡張機能の E2E テストで使う。本物の受け口（inbox.py）を、一時フォルダと空いているポートで動かす。
// 作り物にしないのは、受け口（Python）と拡張機能（TypeScript）のやりとりの形がずれたら気づけるようにするため
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const headers = { 'X-Link-Inbox': '1' };

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

export async function startInbox() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'link-inbox-'));
  for (const file of ['inbox.py', 'jd.py', 'page.html']) await fs.copyFile(path.join(import.meta.dirname, file), path.join(dir, file));
  const port = await freePort();
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ port }));
  const child = spawn(process.platform === 'win32' ? 'python' : 'python3', [path.join(dir, 'inbox.py')], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  const close = async () => {
    if (child.exitCode === null && child.kill()) await once(child, 'exit');
    await fs.rm(dir, { recursive: true, force: true });
  };
  for (let i = 0; ; i++) {
    const ok = await fetch(`${url}/ping`, { headers }).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) break;
    if (i >= 50) {
      await close();
      throw new Error('受け口が動きません');
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    url,
    /** iPhone のショートカットと同じ形で送り、返ってきた文を返す */
    send: async (text) =>
      (
        await fetch(`${url}/add`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        })
      ).text(),
    status: async () => (await fetch(`${url}/status`, { headers })).json(),
    close,
  };
}
