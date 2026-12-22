import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import type { DiscordQuiz } from './discord-quiz.ts';
import { UserError } from './types.ts';
import { QUIZ_PACKS, QUIZ_ROUNDS } from './voice-quiz.ts';
import type { VoiceQuizState } from './quiz-view.ts';

type Dependencies = {
  authenticate: (request: IncomingMessage) => void;
  body: (request: IncomingMessage, maximum: number) => Promise<Record<string, unknown>>;
  json: (response: ServerResponse, status: number, data: unknown) => void;
  limit: (key: string, max: number) => void;
  /** The person behind a sealed Discord sign-in. */
  user: (grant: unknown) => { id: string; name: string };
  servers: () => { id: string; name: string; quiz: DiscordQuiz | null }[];
};
/** A read waits this long for something to change. The website allows 20 seconds. */
const HOLD_MS = 10000;
const MOST_WAITING = 200;
/** Joining, leaving or moving is noticed this fast by a waiting page. */
const LOOK_MS = 500;

/**
 * Guess the Song in a voice channel, played on the website. Discord says which channel a
 * signed-in person is in, so nobody chooses a server and nobody plays from outside.
 */
export class QuizHttp {
  private readonly deps: Dependencies;
  private readonly waiting = new Set<AbortController>();
  private closed = false;
  holdMs = HOLD_MS;
  constructor(deps: Dependencies) {
    this.deps = deps;
  }
  /** Core stops: waiting pages are answered now, and their connections are not kept. */
  close() {
    this.closed = true;
    for (const held of this.waiting) held.abort();
  }
  private find(user: string) {
    for (const { name, quiz } of this.deps.servers()) {
      const channel = quiz?.seat(user);
      if (quiz && channel) return { server: name, quiz, channel };
    }
    return null;
  }
  private state(user: { id: string; name: string }): VoiceQuizState {
    const found = this.find(user.id),
      elsewhere = found ? found.quiz.elsewhere(found.channel) : false,
      game = found && !elsewhere ? found.quiz.view(user.id) : null;
    return {
      signedIn: true,
      name: user.name,
      version: found
        ? `${found.channel.id}.${elsewhere}.${found.quiz.version}.${game !== null}`
        : 'away',
      serverTime: Date.now(),
      place: found ? { server: found.server, channel: found.channel.name } : null,
      elsewhere,
      packs: QUIZ_PACKS,
      rounds: QUIZ_ROUNDS,
      game,
    };
  }
  async handle(request: IncomingMessage, response: ServerResponse) {
    this.deps.authenticate(request);
    if (this.closed) {
      response.setHeader('Connection', 'close');
      throw new UserError('The bot is restarting.', 503);
    }
    if (request.method !== 'POST') throw new UserError('Method not allowed.', 405);
    const input = await this.deps.body(request, 8192),
      user = this.deps.user(input.tokenCipher),
      { action } = input;
    if (action === 'read') {
      this.deps.limit('quiz-read:' + user.id, 240);
      const same = () => input.version === this.state(user).version;
      if (same() && this.waiting.size < MOST_WAITING) {
        const gone = new AbortController(),
          close = () => gone.abort();
        response.once('close', close);
        this.waiting.add(gone);
        try {
          const until = performance.now() + this.holdMs;
          for (let left = this.holdMs; left > 0 && !gone.signal.aborted && same();) {
            const wait = Math.min(LOOK_MS, left),
              quiz = this.find(user.id)?.quiz;
            if (quiz) await quiz.change(wait, gone.signal);
            else await pause(wait, undefined, { signal: gone.signal }).catch(() => {});
            left = until - performance.now();
          }
        } finally {
          this.waiting.delete(gone);
          response.off('close', close);
        }
      }
    } else {
      this.deps.limit('quiz-act:' + user.id, 60);
      const found = this.find(user.id);
      if (!found) throw new UserError('Join a voice channel on a server with the bot first.', 409);
      if (action === 'start') {
        this.deps.limit('quiz-start:' + user.id, 6);
        await found.quiz.startFor(user.id, String(input.pack), Number(input.rounds));
      } else if (action === 'answer')
        await found.quiz.answerFor(
          user.id,
          String(input.game),
          Number(input.round),
          Number(input.choice),
        );
      else if (action === 'stop') await found.quiz.stopFor(user.id, String(input.game));
      else throw new UserError('Unknown game action.');
    }
    if (this.closed) response.setHeader('Connection', 'close');
    if (!response.destroyed) this.deps.json(response, 200, this.state(user));
  }
}
