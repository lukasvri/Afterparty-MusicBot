// Loaded before main.ts in a child process. It replaces Discord's client with an offline
// double, so that everything else in the start and stop of Core is the real thing.
import { EventEmitter } from 'node:events';
import { Server } from 'node:http';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const { REFUSED_GUILD: refused = '' } = process.env,
  servers = ['100000000000000001', '100000000000000002'];
let refusals = Number(process.env.REFUSED_STARTS ?? 0);

const guild = (id: string) => ({
  id,
  name: 'Server ' + id.at(-1),
  iconURL: () => null,
  commands: {
    set: async () => {
      if (id === refused && refusals-- > 0)
        throw Object.assign(new Error('Missing Access'), { code: 50001 });
    },
  },
  channels: { cache: new Map(), fetch: async () => null },
});
class OfflineClient extends EventEmitter {
  user = { id: '900000000000000009', username: 'Afterparty', setActivity() {} };
  ws = { ping: 0 };
  guilds = {
    // The server that refuses comes first, so nothing behind it may depend on it.
    cache: new Map(
      [refused, ...servers.filter((id) => id !== refused)].map((id) => [id, guild(id)]),
    ),
    fetch: async (id: string) => this.guilds.cache.get(id),
  };
  async login() {}
  isReady() {
    return true;
  }
  async destroy() {}
}
(globalThis as { offlineClient?: unknown }).offlineClient = OfflineClient;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== 'discord.js' || !context.parentURL?.endsWith('/src/main.ts'))
      return next(specifier, context);
    const real = JSON.stringify(next(specifier, context).url);
    return {
      url:
        'data:text/javascript,' +
        encodeURIComponent(
          `export {Events,GatewayIntentBits,ActivityType} from ${real};export const Client=globalThis.offlineClient;`,
        ),
      shortCircuit: true,
    };
  },
});

// The website is away.
globalThis.fetch = async () => new Response(null, { status: 503 });
// A test does not wait five minutes for the next attempt.
const interval = globalThis.setInterval;
globalThis.setInterval = ((run: () => void, ms: number) =>
  interval(run, ms === 300000 ? 200 : ms)) as typeof setInterval;

const { close } = DatabaseSync.prototype;
DatabaseSync.prototype.close = function () {
  console.log('closed database');
  close.call(this);
};
const closeServer = Server.prototype.close;
Server.prototype.close = function (done) {
  return closeServer.call(this, (error) => {
    console.log('closed http');
    done?.(error);
  });
};
// Windows cannot deliver SIGTERM to a process.
process.stdin.once('data', () => process.emit('SIGTERM'));
process.stdin.unref?.();
