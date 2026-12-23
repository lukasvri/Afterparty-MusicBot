import { readSetChoice } from '../library/set-address.ts';
import { FESTIVALS, artistName, concertSets, setById } from '../library/set-index.ts';

/** What a shared link to festival sets says in a chat. Only words of our own catalog appear there. */
export function setsPreview(search: URLSearchParams) {
  if (search.get('view') !== 'sets') return null;
  const choice = readSetChoice(search),
    set = setById(choice.set),
    festival = FESTIVALS.find(({ id }) => id === choice.festival),
    year = festival?.years.includes(choice.year) ? ` ${choice.year}` : '',
    artist = artistName(choice.artist);
  const title = set
    ? `${set.artist} at ${set.eventName} ${set.year}`
    : [artist, festival && `${festival.name}${year}`].filter(Boolean).join(' at ');
  return {
    title: title ? `${title} \u00b7 Festival sets` : 'Festival sets',
    description: set
      ? 'Play the full set together, in a room of your own or in Discord. No account needed.'
      : `${concertSets().length.toLocaleString('en')} full festival sets from official uploads. Pick one and hear it together.`,
  };
}
