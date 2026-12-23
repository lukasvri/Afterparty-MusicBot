import { CONCERT_CATALOG } from '../../../../../lib/concert-catalog.ts';
import { setLibrary } from './set-search.ts';

/** The whole catalog, with titles, uploaders and sources. The compact index is in set-index.ts. */
export const { concertSets, searchSets, findSets, featuredSets } = setLibrary(CONCERT_CATALOG);
export { FEATURED_SETS, titleDetail } from './set-search.ts';
