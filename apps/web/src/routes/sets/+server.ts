import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The short address to share. The page itself is a view of the home page, where a room plays on.
export const GET: RequestHandler = ({ url }) => {
  url.searchParams.set('view', 'sets');
  redirect(307, `/?${url.searchParams}`);
};
export const HEAD = GET;
