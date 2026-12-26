/** リンクの受け口（tools/link-inbox/inbox.py）の作り物。拡張機能が使う口だけを、同じ決まりで返す */
export function createFakeInbox() {
  let nextId = 1;
  const inbox = {
    online: true,
    /** 結果の返事だけつながらない */
    dropDone: false,
    triesMax: 5,
    calls: 0,
    waiting: [] as { id: string; url: string; tries: number }[],
    /** 終わった分（新しい順ではなく、終わった順） */
    results: [] as { url: string; ok: boolean; note: string }[],
    put(...urls: string[]) {
      for (const url of urls) inbox.waiting.push({ id: `i${nextId++}`, url, tries: 0 });
    },
    async fetch(input: string, init?: RequestInit): Promise<Response> {
      inbox.calls++;
      const { pathname } = new URL(input);
      if (!inbox.online || (inbox.dropDone && pathname === '/done')) throw new TypeError('Failed to fetch');
      if (new Headers(init?.headers).get('X-Link-Inbox') !== '1') return new Response('', { status: 403 });
      if (pathname === '/ping') return Response.json({ ok: true });
      if (pathname === '/items') return Response.json({ items: inbox.waiting.map(({ id, url }) => ({ id, url })) });
      const { id, ok, note, giveUp } = JSON.parse(String(init?.body)) as {
        id: string;
        ok: boolean;
        note: string;
        giveUp?: boolean;
      };
      const item = inbox.waiting.find((i) => i.id === id);
      if (!item) return Response.json({ final: true });
      item.tries++;
      const final = ok || giveUp === true || item.tries >= inbox.triesMax;
      if (final) {
        inbox.waiting = inbox.waiting.filter((i) => i !== item);
        inbox.results.push({ url: item.url, ok, note });
      }
      return Response.json({ final });
    },
  };
  return inbox;
}

export type FakeInbox = ReturnType<typeof createFakeInbox>;
