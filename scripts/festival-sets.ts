import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { titleDetail, wordsOf } from '../apps/web/src/lib/library/set-search.ts';
import { CONCERT_CATALOG } from '../lib/concert-catalog.ts';

/**
 * The bot's image contains only services/core, so it gets a compact copy of the website's
 * festival library: festival, year, video and "artist | stage and weekend".
 */
export function festivalSets() {
  const events: Record<string, Record<string, Record<string, string>>> = {},
    seen = new Set<string>();
  for (const set of CONCERT_CATALOG) {
    if (seen.has(set.videoId)) continue;
    seen.add(set.videoId);
    const weekend = /\b(?:WE|Weekend) ?(\d)\b/i.exec(set.title),
      detail = [set.stage, weekend && `Weekend ${weekend[1]}`].filter(Boolean).join(' · ');
    ((events[set.eventName] ??= {})[set.year] ??= {})[set.videoId] =
      set.artist + (detail && ` | ${detail}`);
  }
  return events;
}
export const FESTIVAL_SETS_FILE = fileURLToPath(
  new URL('../services/core/src/festival-sets.json', import.meta.url),
);

/**
 * The website's own index: every entry of the catalog without its sources, one set per line. A title
 * is kept when it says more than the rest, and its other words are, so that both find the same.
 */
export function setIndex() {
  const events = [...new Map(CONCERT_CATALOG.map((set) => [set.eventId, set.eventName]))],
    order = events.map(([id]) => id);
  const sets = CONCERT_CATALOG.map((set) => {
    const title = titleDetail(set),
      known = new Set(wordsOf({ ...set, title })),
      words = [...new Set(wordsOf(set))].filter((word) => !known.has(word)).join(' ');
    const row = [set.videoId, order.indexOf(set.eventId), set.year, set.artist, set.stage ?? '', title, words];
    while (row.at(-1) === '') row.pop();
    return row;
  });
  return { events, sets };
}
export const SET_INDEX_FILE = fileURLToPath(new URL('../lib/set-index.json', import.meta.url));
export const setIndexText = ({ events, sets } = setIndex()) =>
  `{\n"events": ${JSON.stringify(events)},\n"sets": [\n${sets.map((row) => JSON.stringify(row)).join(',\n')}\n]\n}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(FESTIVAL_SETS_FILE, JSON.stringify(festivalSets(), null, 2) + '\n');
  writeFileSync(SET_INDEX_FILE, setIndexText());
}
