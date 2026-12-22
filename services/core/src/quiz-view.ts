/** What the website shows of Guess the Song in a voice channel. The answer is only in it after the round. */
export type VoiceQuizGame = {
  id: string;
  pack: string;
  round: number;
  rounds: number;
  phase: 'loading' | 'question' | 'answer' | 'over';
  /** Why the game ended. */
  end: 'finished' | 'stopped' | 'silent' | 'source' | null;
  endsAt: number;
  answerMs: number;
  choices: string[];
  right: number | null;
  song: { name: string; url: string; image: string } | null;
  answered: string[];
  listeners: number;
  mine: { choice: number; points: number | null } | null;
  players: { name: string; points: number; right: number; me: boolean }[];
};
export type VoiceQuizState = {
  signedIn: true;
  name: string;
  /** Changes with everything shown here. Send it back to wait for the next change. */
  version: string;
  serverTime: number;
  /** The voice channel this person is in now, on a server with the bot. */
  place: { server: string; channel: string } | null;
  /** The bot is with other people in another channel of that server. */
  elsewhere: boolean;
  packs: { id: string; name: string }[];
  rounds: { min: number; max: number; usual: number };
  game: VoiceQuizGame | null;
};
