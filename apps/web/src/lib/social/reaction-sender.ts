import { timeoutSignal } from '../../../../../lib/abort-signals.ts';
import { browserStorage } from '../../../../../lib/browser-storage.ts';
import type { Room } from '../../../../../lib/types.ts';
import { socialHeaders } from './room-social-client.ts';

export type ReactionResult = 'sent' | 'sign-in' | 'busy' | 'off' | 'failed';
type Options = {
  fetch?: typeof fetch;
  storage?: Pick<typeof browserStorage, 'get' | 'set'>;
};

/** Sends reactions. The first one also joins, so listening alone never asks for anything. */
export function createReactionSender(options: Options = {}) {
  const storage = options.storage ?? browserStorage;
  let token = '',
    joined = '',
    joining: Promise<ReactionResult> | null = null;
  const post = (
    room: Pick<Room, 'code' | 'mode' | 'guildId' | 'playbackKey'>,
    fields: Record<string, string>,
  ) =>
    (options.fetch ?? fetch)('/api/social', {
      method: 'POST',
      headers: socialHeaders(storage, room.code),
      cache: 'no-store',
      signal: timeoutSignal(8000),
      body: JSON.stringify({
        ...fields,
        scope: room.mode === 'discord' ? 'guild' : 'room',
        scopeId: room.mode === 'discord' ? room.guildId : room.code,
        playbackKey: room.playbackKey,
      }),
    });
  const refusal = (status: number): ReactionResult =>
    status === 429 ? 'busy' : status === 403 ? 'off' : 'failed';
  const join = async (room: Parameters<typeof post>[0]): Promise<ReactionResult> => {
    const response = await post(room, { action: 'join' });
    if (response.status === 401) return 'sign-in';
    if (!response.ok) return refusal(response.status);
    const data = (await response.json()) as { token?: unknown };
    if (typeof data.token !== 'string' || !data.token) return 'failed';
    token = data.token;
    return 'sent';
  };
  return async (
    room: Parameters<typeof post>[0],
    emoji: string,
    eventId: string,
  ): Promise<ReactionResult> => {
    const target = `${room.mode}:${room.guildId ?? room.code}`;
    if (joined !== target) token = '';
    joined = target;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!token) {
          // Several quick presses share one join.
          joining ??= join(room).finally(() => {
            joining = null;
          });
          const result = await joining;
          if (result !== 'sent') return result;
        }
        const response = await post(room, { action: 'reaction', emoji, eventId, token });
        if (response.ok) return 'sent';
        if (response.status !== 401) return refusal(response.status);
        // The half-hour pass ran out.
        token = '';
      }
    } catch {
      /* The network is away. The music has its own message for that. */
    }
    return 'failed';
  };
}
