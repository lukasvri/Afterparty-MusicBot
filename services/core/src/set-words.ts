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

/** Everybody on a shared set can be followed or found on their own as well. */
export function performersOf(artist: string) {
  const members = artist
    .replace(/\s*\([^)]*\)/g, '')
    .split(/\s+(?:b[2-9]b|x|presents|feat\.?)\s+/i)
    .map((name) => name.trim())
    .filter(Boolean);
  return [...new Set([artist, ...members])];
}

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

/** Edits between two words, where swapping two neighbouring letters is one. Stops counting above `most`. */
function distance(a: string, b: string, most: number) {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [],
    row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + Number(a[i - 1] !== b[j - 1]),
        i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]
          ? before[j - 2] + 1
          : Infinity,
      );
    }
    before = row;
    row = next;
  }
  return row[b.length];
}

/**
 * The same words with typing mistakes replaced by the nearest known word, or null when there is
 * nothing to correct. Meant for a search that found nothing. Numbers, short words and the start of
 * a known word stay. One mistake is forgiven, and two from eight letters.
 */
export function closestWords(
  terms: readonly string[],
  vocabulary: readonly string[],
): string[] | null {
  let changed = false;
  const corrected = terms.map((term) => {
    if (term.length < 4 || /\d/.test(term) || vocabulary.some((word) => word.startsWith(term)))
      return term;
    let most = term.length >= 8 ? 2 : 1,
      best = term;
    for (const word of vocabulary) {
      // People rarely get the first letter wrong, and short words have too many neighbours.
      if (word[0] !== term[0] && term.length < 8) continue;
      // "Roses" is not a mistyped "Rose".
      if (term === word + 's') continue;
      const found = distance(term, word, most);
      if (found > most) continue;
      best = word;
      changed = true;
      if (found <= 1) break;
      most = found - 1;
    }
    return best;
  });
  return changed ? corrected : null;
}
