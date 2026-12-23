import { counters } from './counters.ts';
import type { Engine } from './engine.ts';
import { tidy } from './player-message.ts';

/** Skipping through a few songs is one new line. */
const SONG_SETTLES_MS = 3000;
/** The end of one song and the start of the next are a moment apart. */
const REST_SETTLES_MS = 10_000;
/** Discord does not say how often the line may change. */
const BETWEEN_WRITES_MS = 10_000;
/** No access, no permission, or no such channel. Asking again would not help. */
const REFUSALS = new Set([50001, 50013, 10003]);
const REMEMBERED = 'voice-status';

type Sound = Pick<Engine, 'current' | 'paused' | 'autoPaused' | 'lent'> & {
  settings: { voiceStatus: boolean };
};
/** The line that fits the music now. Null when there is nothing to say. */
export function statusLine({ settings, lent, current, paused, autoPaused }: Sound) {
  if (!settings.voiceStatus) return null;
  // The line is seen by everyone who guesses, so a game says nothing about its songs.
  if (lent) return '🎵 Guess the Song';
  if (!current) return null;
  const artist = tidy(current.artist, 50, false),
    title = tidy(current.title, 80),
    song = artist && !title.toLowerCase().includes(artist.toLowerCase());
  return `${paused && !autoPaused ? '⏸ Paused ·' : '🎵'} ${song ? artist + ' · ' : ''}${title}`;
}
/** Discord may give a line back with other spaces or marks than it got. */
const sameLine = (a: string, b: string) => {
  const [first, second] = [a, b].map((line) => line.replace(/[^\p{L}\p{N}]/gu, ''));
  return a === b || (first !== '' && first === second);
};

type Discord = {
  /** Null removes the line. */
  put(channelId: string, line: string | null): Promise<unknown>;
  allowed(channelId: string): boolean;
  /** Asks which line the channel has. The answer comes to `heard`. */
  ask(): void;
};
type Memory = {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
  trySave(save: () => void): void;
};

/**
 * The line under the name of the voice channel the bot is in. It belongs to the listeners: a line
 * that somebody else wrote stays until it is removed.
 */
export class VoiceStatus {
  private discord: Discord;
  private store: Memory;
  private channel = '';
  private wanted: string | null = null;
  /** Our own line, as far as we know. */
  private shown: string | null = null;
  /** Our last lines. One of them can be reported after the next one was sent. */
  private own: string[] = [];
  private foreign = false;
  private refused = false;
  private sending: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wroteAt = -Infinity;
  constructor(discord: Discord, store: Memory) {
    this.discord = discord;
    this.store = store;
  }
  /** The bot is in this channel now, also when it came back or somebody moved it. */
  enter(channelId: string, line: string | null) {
    this.wait(null);
    this.channel = channelId;
    this.shown = this.wanted = null;
    this.foreign = this.refused = false;
    // Our own line can still be there after a restart.
    const last = this.store.get<string | null>(REMEMBERED, null);
    if (last && !this.own.includes(last)) this.own.push(last);
    this.discord.ask();
    this.show(line);
  }
  show(line: string | null) {
    if (!this.channel || line === this.wanted) return;
    this.wanted = line;
    this.wait(!line || line.startsWith('⏸') ? REST_SETTLES_MS : SONG_SETTLES_MS);
  }
  /** What Discord says the channel shows, whoever wrote it. */
  heard(channelId: string, line: string | null | undefined) {
    if (!this.channel || channelId !== this.channel) return;
    const before = this.foreign;
    const ours = line ? this.own.findLast((sent) => sameLine(sent, line)) : undefined;
    this.foreign = Boolean(line) && ours === undefined;
    // As it was sent. The changed text would look like another line, and be written again.
    this.shown = ours ?? null;
    if (before && !this.foreign) this.wait(SONG_SETTLES_MS);
    // A line from before a restart, with nothing playing now.
    else if (this.shown !== null && this.shown !== this.wanted && !this.timer && !this.sending)
      this.wait(REST_SETTLES_MS);
  }
  /**
   * Takes our line away. That needs the bot to be in the channel, so the caller waits for the
   * promise before leaving. Null when there is nothing of ours to take away.
   */
  leave(present: boolean): Promise<void> | null {
    const { channel, sending, shown, foreign, refused } = this;
    this.wait(null);
    this.channel = '';
    this.shown = this.wanted = null;
    if (!present || !channel || foreign || refused || (!sending && shown === null)) return null;
    return (async () => {
      await sending;
      await this.discord.put(channel, null).catch(() => {});
    })();
  }
  private wait(ms: number | null) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (ms === null) return;
    const rest = this.wroteAt + BETWEEN_WRITES_MS - Date.now();
    this.timer = setTimeout(() => this.write(), Math.max(ms, rest));
    this.timer.unref();
  }
  private write() {
    this.timer = null;
    const { channel, wanted } = this;
    if (!channel || this.foreign || this.refused || this.sending) return;
    if (wanted === this.shown || !this.discord.allowed(channel)) return;
    this.wroteAt = Date.now();
    if (wanted) {
      this.own = [...this.own, wanted].slice(-4);
      this.store.trySave(() => this.store.set(REMEMBERED, wanted));
    }
    this.sending = this.discord
      .put(channel, wanted)
      .then(
        () => {
          if (channel === this.channel && !this.foreign) this.shown = wanted;
        },
        (error: { code?: unknown }) => {
          counters.add('voice-status-refused');
          if (channel === this.channel) this.refused = REFUSALS.has(Number(error?.code));
        },
      )
      .finally(() => {
        this.sending = null;
        // The newest line counts. Whatever was wanted in between is never sent.
        if (this.channel && !this.timer && (this.wanted !== wanted || this.channel !== channel))
          this.wait(0);
      });
  }
}
