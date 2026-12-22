import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
if (process.argv[1] === fileURLToPath(import.meta.url))
  writeFileSync(FESTIVAL_SETS_FILE, JSON.stringify(festivalSets(), null, 2) + '\n');
