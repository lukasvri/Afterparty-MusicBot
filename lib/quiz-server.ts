import { body, fail, limit } from '@/lib/server';
import { discordSession } from '@/lib/discord-auth';
import { coreUrl } from '@/lib/core-server';

/** Only the signed-in Discord person and the fields of one action reach Core. Null means signed out. */
export async function quizInput(request: Request) {
  const input = await body(request, 2048), { action } = input;
  if (!['read', 'start', 'answer', 'stop'].includes(String(action))) fail(400, 'Unknown game action.');
  const session = await discordSession(request);
  // Core limits each signed-in person. Waiting for news costs no database write, and friends
  // behind one address cannot use up each other's answers.
  if (!session) { await limit(request, 'quiz-visitor', 120, 60000); return null; }
  if (action !== 'read') await limit(request, 'quiz-act', 600, 60000);
  if (!coreUrl()) fail(503, 'The bot is not connected right now.');
  const fields = { read: ['version'], start: ['pack', 'rounds'], answer: ['game', 'round', 'choice'], stop: ['game'] }[
    action as 'read' | 'start' | 'answer' | 'stop'];
  return { action, tokenCipher: session.token_cipher,
    ...Object.fromEntries(fields.filter(name => ['string', 'number'].includes(typeof input[name])).map(name => [name, input[name]])) };
}
