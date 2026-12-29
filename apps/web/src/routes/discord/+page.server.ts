import { spotifyClientId } from '#lib/server/spotify.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => ({ spotifyClientId: spotifyClientId() });
