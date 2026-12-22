import { normalized } from './matching.ts';

/** Words that ask for a whole set without naming one. */
const ASKS = new Set('live liveset set sets concert festival'.split(' '));
/** Words that say nothing about which set is meant. */
const SILENT = new Set([...ASKS, ...'a and at by dj from full in the weekend'.split(' ')]);
const FESTIVAL = /\b(?:tomorrowland|ultra|edc|creamfields|red rocks|amsterdam rai)\b/;

/**
 * The words that tell festival sets apart, for a set or for what somebody types. The bot and the
 * website share them, so both understand the same searches. "WE2", "w2" and "Weekend 2" are one
 * word, because a loose 2 would also fit every year from 2000.
 */
export const setWords = (value: string) =>
  normalized(value.slice(0, 300))
    .replace(/\b(?:weekend|we|w) ?(\d)\b/g, 'weekend$1')
    .split(' ')
    .filter((word) => word && !SILENT.has(word));

/** Whether the words name a festival, and whether they ask for a set in any other way. */
export function setRequest(query: string) {
  const text = normalized(query),
    festival = FESTIVAL.test(text);
  return {
    festival,
    asks:
      festival ||
      text.split(' ').some((word) => ASKS.has(word)) ||
      setWords(query).some((word) => /^weekend\d$/.test(word)),
  };
}

/** Words match from their start. One or two letters must be the whole word until typing ends. */
export const hasWord = (words: readonly string[], term: string, typing: boolean) =>
  words.some((word) => (term.length > 2 || typing ? word.startsWith(term) : word === term));
