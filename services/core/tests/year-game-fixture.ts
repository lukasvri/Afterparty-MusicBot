import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { GuessHttp } from '../src/guess-http.ts';
import type { GuessResult } from '../src/guess-game.ts';
import { YearSongs } from '../src/guess-year.ts';
import { UserError, type Track } from '../src/types.ts';

export type YearAnswer = GuessResult & { token?: string; canManage: boolean; error?: string };
export const ROOM = 'YEARGAME';
/** The real game behind its real HTTP handler. Only the search for the videos is synthetic. */
export async function yearGame(
  t: TestContext,
  match: (title: string) => Promise<Partial<Track>> = async () => ({}),
) {
  let next = 0;
  const years = new YearSongs(async ({ title }) => ({
    id: `video${String(++next).padStart(6, '0')}`,
    entryId: randomUUID(),
    title,
    artist: 'Channel',
    image: '',
    duration: 200,
    live: false,
    embeddable: true,
    ...(await match(title)),
  }));
  const game = new GuessHttp({
    key: 'synthetic-year-game-key',
    authenticate: () => {},
    body: async (request) => {
      let text = '';
      for await (const part of request) text += part;
      return JSON.parse(text) as Record<string, unknown>;
    },
    json: (response, status, data) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(data));
    },
    guild: async () => ({ canManage: false }),
    browserRoom: (id) => id === ROOM,
    years,
  });
  const server = createServer((request, response) => {
    game.handle(request, response).catch((error: unknown) => {
      response.writeHead(error instanceof UserError ? error.status : 500);
      response.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Failed.' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  /** What the website adds to the request of a page: the room it may enter, and whether it hosts. */
  const send = async (host: boolean, input: Record<string, unknown>) => {
    const response = await fetch(url, {
      method: 'POST',
      body: JSON.stringify({ ...input, host, roomExpiresAt: Date.now() + 3600000 }),
    });
    return { status: response.status, data: (await response.json()) as YearAnswer };
  };
  return { send, years };
}
