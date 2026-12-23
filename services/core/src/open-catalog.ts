import { appleArtistSongs } from './apple-music.ts';
import type { CatalogSong } from './matching.ts';
import { catalogTitle, normalized } from './matching.ts';

const LABS = 'https://labs.api.listenbrainz.org/';
const LISTENBRAINZ = 'https://api.listenbrainz.org/1/';
const MUSICBRAINZ = 'https://musicbrainz.org/ws/2/';
const REST_MS = 60_000;
const REFUSED_REST_MS = 6 * 3600_000;
/** Both services allow one request a second from an application. */
const SPACING_MS = 1100;
/** A longer queue is worse than doing without: somebody is waiting for the next song. */
const LONGEST_WAIT_MS = 8000;
/** The same goes for all requests of one lookup together. Two lookups at once still fit. */
const LOOKUP_MS = 12_000;
const REQUEST_MS = 6000;
/** People who listened to both in one sitting, over about twenty years of listening. */
const TOGETHER =
  'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30';
// The service answers with an error page when the address gets much longer than this allows.
const SIMILAR_ARTISTS = 60;
const RELATED = 20;
const SONGS_PER_ARTIST = 3;
/** Below this, two artists share listeners but hardly a style. */
const SAME_STYLE = 0.4;
const MBID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
const rows = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const mbid = (value: unknown) => (typeof value === 'string' && MBID.test(value) ? value : null);
/** Lengths are in milliseconds, and unknown for some recordings. */
const seconds = (value: unknown) =>
  typeof value === 'number' && value > 0 ? Math.round(value / 1000) : 0;

/** How often people gave an artist each genre. Large counts are damped. */
const styleOf = (artist: Json) =>
  new Map(
    rows(object(artist.tag).artist)
      .filter((tag) => tag.genre_mbid && Number(tag.count) > 0)
      .map((tag) => [text(tag.tag), Math.sqrt(Number(tag.count))] as const),
  );
/** 1 for the same mix of genres, 0 for nothing in common. */
function likeness(a: Map<string, number> | undefined, b: Map<string, number> | undefined) {
  if (!a?.size || !b?.size) return 0;
  let shared = 0;
  for (const [tag, weight] of a) shared += weight * (b.get(tag) ?? 0);
  return shared / Math.hypot(...a.values()) / Math.hypot(...b.values());
}

/** One question that takes several requests. No request starts after `until`. */
type Lookup = { order: number; until: number };

/**
 * Turns and pauses for the open services. Every Discord server has its own catalog, but the rules
 * count the whole application, so all catalogs in a process share one of these.
 */
export class CatalogPace {
  private readonly next = new Map<string, number>();
  private readonly resting = new Map<string, number>();
  private readonly waiting = new Map<string, Lookup[]>();
  private lookups = 0;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<unknown>;
  constructor(
    // Unlike the time of day, this clock is never set back or forward.
    now: () => number = () => performance.now(),
    wait: (ms: number) => Promise<unknown> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.now = now;
    this.wait = wait;
  }
  private check(host: string) {
    if ((this.resting.get(host) ?? 0) > this.now())
      throw new Error('The open music catalog is resting');
  }
  begin(): Lookup {
    return { order: ++this.lookups, until: this.now() + LOOKUP_MS };
  }
  /** How long a request may take. */
  left(lookup: Lookup) {
    return Math.max(1, Math.ceil(Math.min(REQUEST_MS, lookup.until - this.now())));
  }
  /**
   * Resolves when a request to this host may start. A lookup that began earlier goes first: if
   * all of them took turns, a crowd would run out of time together and nobody would get an answer.
   */
  async turn(host: string, lookup: Lookup) {
    // The labs and the ordinary address are one service.
    const service = host.split('.').slice(-2).join('.'),
      line = this.waiting.get(service) ?? [],
      asked = this.now();
    this.waiting.set(service, line);
    line.push(lookup);
    try {
      for (;;) {
        this.check(host);
        const now = this.now(),
          ahead = line.filter((other) => other.order < lookup.order).length,
          start = Math.max(now, this.next.get(service) ?? 0) + ahead * SPACING_MS;
        if (start - asked > LONGEST_WAIT_MS || start > lookup.until)
          throw new Error('The open music catalog is busy');
        if (start <= now) {
          this.next.set(service, now + SPACING_MS);
          return;
        }
        await this.wait(start - now);
      }
    } finally {
      line.splice(line.indexOf(lookup), 1);
    }
  }
  rest(host: string, ms: number) {
    this.resting.set(host, this.now() + ms);
  }
}
const sharedPace = new CatalogPace();

const PROJECT_PAGE = 'https://ap.openworks.no/support';
/** MetaBrainz asks for a page where the people behind an application can be reached. */
export function contactAgent(site: string, version: string) {
  const url = URL.parse(site),
    own = url?.protocol === 'https:' && url.hostname.includes('.');
  return `Afterparty/${version || '3.0'} ( ${own ? `https://${url.host}/support` : PROJECT_PAGE} )`;
}

/** How long a busy service wants to be left alone, in milliseconds. */
function restFor(headers: Headers) {
  const after = headers.get('retry-after') ?? headers.get('x-ratelimit-reset-in');
  if (!after?.trim()) return REST_MS;
  const ms = /^\s*\d+(?:\.\d+)?\s*$/.test(after)
    ? Number(after) * 1000
    : Date.parse(after) - Date.now();
  return Number.isFinite(ms) ? Math.min(REFUSED_REST_MS, Math.max(SPACING_MS, ms)) : REST_MS;
}

/**
 * Related artists and their most played songs from ListenBrainz and MusicBrainz. Both are open
 * databases (CC0) that need no account. They supply names only, never audio.
 */
export class OpenCatalog {
  private readonly request: typeof fetch;
  private readonly pace: CatalogPace;
  private readonly agent: string;
  constructor(
    request: typeof fetch = fetch,
    {
      pace = sharedPace,
      agent = contactAgent('', ''),
    }: { pace?: CatalogPace; agent?: string } = {},
  ) {
    this.request = request;
    this.pace = pace;
    this.agent = agent;
  }
  private async read(lookup: Lookup, url: URL, body?: unknown): Promise<unknown> {
    await this.pace.turn(url.host, lookup);
    const response = await this.request(url, {
      signal: AbortSignal.timeout(this.pace.left(lookup)),
      headers: {
        'User-Agent': this.agent,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    if (
      response.status === 429 ||
      response.status === 503 ||
      Number(response.headers.get('x-ratelimit-remaining') ?? 1) <= 0
    )
      this.pace.rest(url.host, restFor(response.headers));
    // Some parts now ask for an account. A refusal is an answer, not something to try again.
    if (response.status === 401 || response.status === 403)
      this.pace.rest(url.host, REFUSED_REST_MS);
    if (!response.ok) throw new Error('The open music catalog is unavailable');
    const answer = await response.text();
    try {
      return JSON.parse(answer);
    } catch {
      // An overloaded or guarded service can answer with a web page and still call it a success.
      this.pace.rest(url.host, REST_MS);
      throw new Error('The open music catalog is unavailable');
    }
  }
  private url(base: string, path: string, query: Record<string, string> = {}) {
    const url = new URL(path, base);
    url.search = new URLSearchParams(query).toString().replaceAll('%2C', ',');
    return url;
  }
  /** The artist of a song that the catalog knows by both names. */
  private async artistOf(lookup: Lookup, artist: string, title: string) {
    const wanted = normalized(artist),
      song = normalized(catalogTitle(title));
    if (!wanted || !song) return null;
    const same = (credit: unknown, recording: unknown) => {
      const name = normalized(text(credit));
      return (
        Boolean(name) &&
        normalized(catalogTitle(text(recording))) === song &&
        (name === wanted || name.startsWith(wanted + ' ') || wanted.startsWith(name + ' '))
      );
    };
    const found = rows(
      await this.read(lookup, this.url(LABS, 'acr-lookup/json'), [
        { artist_credit_name: artist, recording_name: catalogTitle(title) },
      ]),
    )[0];
    if (found && same(found.artist_credit_name, found.recording_name))
      return mbid((found.artist_mbids as unknown[] | undefined)?.[0]);
    // The exact lookup misses a song that credits a guest. The search finds it by its words.
    const hit = rows(
      await this.read(lookup, this.url(LABS, 'recording-search/json'), [
        { query: `${artist} ${catalogTitle(title)}` },
      ]),
    ).find((row) => mbid(row.recording_mbid) && same(row.artist_credit_name, row.recording_name));
    if (!hit) return null;
    const recording = String(hit.recording_mbid);
    const details = await this.recordings(lookup, [recording]);
    return mbid(rows(object(object(details[recording]).artist).artists)[0]?.artist_mbid);
  }
  /** Without a song to confirm it, the name must be exactly the same. */
  private async artistNamed(lookup: Lookup, name: string) {
    const wanted = normalized(name);
    if (!wanted) return null;
    try {
      const answer = object(
        await this.read(
          lookup,
          this.url(MUSICBRAINZ, 'artist', {
            query: `artist:"${name.replace(/["\\]/g, ' ')}"`,
            fmt: 'json',
            limit: '3',
          }),
        ),
      );
      const first = rows(answer.artists)[0] ?? {},
        id = mbid(first.id);
      return id && normalized(text(first.name)) === wanted ? { id, name: text(first.name) } : null;
    } catch {
      // MusicBrainz is often too busy to answer. One of the artist's own songs leads there too.
      const songs = (
        await appleArtistSongs(name, (input, init) =>
          this.request(input, { ...init, signal: AbortSignal.timeout(this.pace.left(lookup)) }),
        )
      ).filter((song) => normalized(song.artist) === wanted);
      for (const song of songs.slice(0, 3)) {
        const id = await this.artistOf(lookup, name, song.title);
        if (id) return { id, name: song.artist };
      }
      return null;
    }
  }
  /**
   * Artists that share both listeners and style with this one, closest first. Shared listeners
   * alone favor whoever is famous: a festival DJ would lead to pop stars. When the styles cannot
   * be read there is therefore no answer, so that nobody keeps such a list.
   */
  private async around(lookup: Lookup, id: string) {
    const answer = await this.read(lookup, this.url(LABS, 'similar-artists/json'), [
      { artist_mbids: [id], algorithm: TOGETHER },
    ]);
    const list = Array.isArray(answer) && Array.isArray(answer[0]) ? answer[0] : answer;
    const near = rows(list)
      .map((row) => ({
        id: mbid(row.artist_mbid),
        name: text(row.name),
        together: Number(row.score) || 0,
      }))
      .filter((row) => row.id && row.id !== id && row.name && row.name.length <= 100)
      .slice(0, SIMILAR_ARTISTS) as { id: string; name: string; together: number }[];
    if (!near.length) return [];
    const styles = new Map(
      rows(
        await this.read(
          lookup,
          this.url(LISTENBRAINZ, 'metadata/artist/', {
            inc: 'tag',
            artist_mbids: [id, ...near.map((artist) => artist.id)].join(','),
          }),
        ),
      ).map((row) => [row.artist_mbid, styleOf(row)]),
    );
    const own = styles.get(id);
    const ranked = near
      .map((artist) => ({ ...artist, style: likeness(own, styles.get(artist.id)) }))
      .sort((a, b) => b.style * Math.sqrt(b.together) - a.style * Math.sqrt(a.together));
    const alike = ranked.filter((artist) => artist.style >= SAME_STYLE);
    // Small and local artists often have no style noted. Shared listeners are then all there is.
    return own?.size ? alike.slice(0, RELATED) : near.slice(0, RELATED);
  }
  /** Songs that people play around the artist of this song. */
  async similar(artist: string, title: string): Promise<CatalogSong[]> {
    const lookup = this.pace.begin(),
      id = await this.artistOf(lookup, artist, title);
    if (!id) return [];
    const near = await this.around(lookup, id);
    if (!near.length) return [];
    const answer = object(
      await this.read(
        lookup,
        this.url(LISTENBRAINZ, `lb-radio/artist/${id}`, {
          mode: 'easy',
          max_similar_artists: String(SIMILAR_ARTISTS),
          max_recordings_per_artist: '10',
          pop_begin: '90',
          pop_end: '100',
        }),
      ),
    );
    const picks = near.map((artist) =>
      rows(answer[artist.id])
        .filter((song) => mbid(song.recording_mbid))
        .sort((a, b) => Number(b.total_listen_count) - Number(a.total_listen_count))
        .slice(0, SONGS_PER_ARTIST)
        .map((song) => String(song.recording_mbid)),
    );
    // One song by everybody before the second by anybody.
    const ids = Array.from({ length: SONGS_PER_ARTIST }, (_, index) =>
      picks.flatMap((songs) => songs[index] ?? []),
    )
      .flat()
      .slice(0, SIMILAR_ARTISTS);
    if (!ids.length) return [];
    const details = await this.recordings(lookup, ids);
    return ids.flatMap((recording) => {
      const item = object(details[recording]),
        song = object(item.recording),
        credit = object(item.artist);
      const title = text(song.name),
        name = text(credit.name);
      if (!title || !name) return [];
      const artists = rows(credit.artists).map((member) => text(member.name));
      return [
        {
          title,
          artist: name,
          ...(artists.length > 1 && artists.every(Boolean) ? { artists } : {}),
          duration: seconds(song.length),
        },
      ];
    });
  }
  private async recordings(lookup: Lookup, ids: string[]) {
    return object(
      await this.read(
        lookup,
        this.url(LISTENBRAINZ, 'metadata/recording/', {
          inc: 'artist',
          recording_mbids: ids.join(','),
        }),
      ),
    );
  }
  async related(name: string): Promise<{ artist: string; related: string[] } | null> {
    const lookup = this.pace.begin(),
      found = await this.artistNamed(lookup, name);
    if (!found) return null;
    const near = await this.around(lookup, found.id);
    return { artist: found.name, related: near.map((artist) => artist.name) };
  }
}
