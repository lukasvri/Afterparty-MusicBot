import { api, ApiError } from '@/lib/server';
import { coreRequest } from '@/lib/core-server';
import { quizInput } from '@/lib/quiz-server';

/** Being signed out is an ordinary state of this page, not a failed request. */
export const POST = (request: Request) => api(async () => {
  const input = await quizInput(request);
  if (!input) return { signedIn: false };
  try { return await coreRequest('/v1/quiz', 'POST', input, {}, request.signal); }
  catch (error) {
    const { status, message } = Object(error) as { status?: number; message?: string };
    if (status === 401) return { signedIn: false };
    // A refused action is explained by Core. Anything else says nothing useful to a player.
    if (status && status < 500) throw new ApiError(status, message ?? 'The action could not be completed.');
    throw new ApiError(503, status === 503 && message ? message : 'The bot is not answering right now. Trying again.');
  }
});
