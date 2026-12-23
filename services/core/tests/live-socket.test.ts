import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { Store } from '../src/store.ts';
import { Providers } from '../src/providers.ts';
import { Engine } from '../src/engine.ts';
import { Commands } from '../src/commands.ts';
import { createServers } from '../src/server.ts';
import type { Sink } from '../src/audio.ts';

const sink: Sink = {
  onIdle: null,
  onError: null,
  play() {},
  pause() {},
  resume() {},
  stop() {},
  duration: () => 0,
  advancing: () => false,
  buffering: () => false,
};

test('Core refuses every connection upgrade and keeps answering', async () => {
  const store = new Store(':memory:');
  const engine = new Engine(store, new Providers(store, {}), sink);
  clearInterval(engine.timer);
  const servers = await createServers(engine, new Commands(engine), {
    key: 'synthetic-key',
    origin: 'https://site.example',
    publicPort: 0,
    host: '127.0.0.1',
  });
  const { port } = servers.publicServer.address() as { port: number };
  try {
    for (const [path, bytes] of [
      ['/live', 'ffffffffffff'],
      ['/live', '818200000000fffe'],
      ['/events', '81fe100000000000'],
      ['/health', ''],
    ]) {
      const socket = connect(port, '127.0.0.1');
      socket.on('error', () => {});
      socket.setTimeout(5000, () => socket.destroy());
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: core.example\r\nOrigin: https://site.example\r\n` +
          'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
          'Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n',
      );
      const closed = new Promise((resolve) => socket.once('close', resolve));
      const [answer] = await once(socket, 'data');
      assert.match(String(answer), /^HTTP\/1\.1 400 /);
      socket.write(Buffer.from(bytes, 'hex'));
      socket.resume();
      await closed;
    }
    // No Discord here, so 503 is the ordinary answer of a running Core.
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 503);
  } finally {
    await servers.close();
    engine.close();
    store.close();
  }
});
