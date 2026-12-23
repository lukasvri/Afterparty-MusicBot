import { selectConcertRadio } from './concert-radio.ts';
import { festivalLibrary } from './festival-sets.ts';
import type { YouTubeResponses, ExtractedMedia } from './external-types.ts';
import {
  metadataGenres,
  metadataMusic,
  radioArtist,
  radioTitle,
  sameRadioRecording,
  uploadMatchesCatalog,
  RADIO_HISTORY_LIMIT,
  type RadioTrack,
} from './radio.ts';
import {
  ExtractorFormatError,
  runJson,
  type ExtractorProfile,
  type ExtractorTiming,
} from './extractor.ts';
export { runJson } from './extractor.ts';
import { randomUUID } from 'node:crypto';
import {
  SpotifyCatalog,
  spotifyRef,
  expandSpotifyLink,
  type SpotifyLoadSummary,
} from './spotify.ts';
import { normalizePlaylistUrl } from './playlist-url.ts';
import { metadataAiGenerated } from './music-content.ts';
import { verifyRadioContent } from './youtube-content.ts';
import { youtubeSearch, type PageUse } from './youtube-search.ts';
import {
  rankMusicSearch,
  MUSIC_SEARCH_CACHE_MS,
  EMPTY_MUSIC_SEARCH_CACHE_MS,
  MANUAL_MUSIC_SEARCH_CACHE_PREFIX,
} from './music-search.ts';
import { deezerRef, deezerShareUrl, expandDeezerLink, loadDeezer } from './deezer.ts';
import { resolveSoundcloud, soundcloudUrl } from './soundcloud.ts';
import { Audius, audiusStream, audiusUrl } from './audius.ts';
import { appleRef, isAppleMusic, loadApple } from './apple-music.ts';
import { contactAgent, OpenCatalog } from './open-catalog.ts';
import { packageVersion } from './guess-source-config.ts';
import type { ListedSong } from './playlist-songs.ts';
import { Recommendations } from './recommendations.ts';
import {
  catalogTitle,
  channelName,
  scoreMatch,
  scoreRadioEdit,
  preferMatch,
  normalized,
  mapLimited,
  type CatalogSong,
} from './matching.ts';
export { normalized, scoreMatch } from './matching.ts';
import { selectRadio, type RadioCatalog } from './radio-pipeline.ts';
import { favoriteRecording } from './recommendation-ranking.ts';
import { Store } from './store.ts';
import { NoMatchError, UserError, onYouTube, publicTrack, type Track } from './types.ts';
import {
  ProviderWork,
  CORE_SEARCH_DEADLINE_MS,
  CORE_SEARCH_RESULTS_MS,
  CORE_SEARCH_FIRST_PAGE_SIZE,
  CORE_SEARCH_TAIL_MS,
  CORE_SEARCH_RETRY_MS,
} from './provider-work.ts';
function extractedCatalogArtist(media: ExtractedMedia) {
  const original = media.artist ?? media.uploader ?? 'YouTube';
  const artists = media.artists;
  const unchanged = { artist: original };
  if (
    !Array.isArray(artists) ||
    !artists.length ||
    artists.length > 16 ||
    !artists.every(
      (artist) => typeof artist === 'string' && Boolean(artist.trim()) && artist.length <= 200,
    )
  )
    return unchanged;
  const uploader = (media.uploader ?? '').replace(/(?:\s*-\s*Topic|VEVO)$/i, '').trim();
  // A list distinguishes collaborators from a comma inside one artist name.
  // Do not guess a lead from list order: require the named uploader to agree.
  const artist =
    artists.length === 1
      ? artists[0].trim()
      : artists.find((artist) => normalized(artist) === normalized(uploader))?.trim();
  if (!artist) return unchanged;
  // Retain a private exact alias for older persisted combined credits. A
  // contradictory/free-form artist string is never evidence for this alias.
  return {
    artist,
    ...(normalized(original) !== normalized(artist) &&
    normalized(original) === normalized(artists.join(', '))
      ? { artistCredit: original }
      : {}),
  };
}
function cachedArtistCredit(song: CatalogSong, track: Track, cached: Track) {
  const evidence = cached.catalog;
  if (
    typeof evidence?.artistCredit !== 'string' ||
    !evidence.artistCredit.trim() ||
    normalized(evidence.artist) !== normalized(song.artist) ||
    cached.id !== track.id ||
    (cached.source ?? 'youtube') !== (track.source ?? 'youtube') ||
    !Number.isFinite(cached.duration) ||
    cached.duration <= 0 ||
    !Number.isFinite(track.duration) ||
    track.duration <= 0
  )
    return;
  const observedArtist =
    radioArtist(track) || track.artist.replace(/(?:\s*-\s*Topic|VEVO)$/i, '').trim();
  if (normalized(observedArtist) !== normalized(song.artist)) return;
  // API metadata has no private catalog. Compare its actual title/version and
  // duration with the verified cached recording before restoring that proof.
  const observed = {
    ...track,
    catalog: { artist: evidence.artist, title: radioTitle(track), duration: track.duration },
  };
  return sameRadioRecording(cached, observed) ? evidence.artistCredit : undefined;
}
function matchedCatalog(song: CatalogSong, track: Track, cached?: Track): CatalogSong {
  const catalog = { ...song };
  delete catalog.artistCredit;
  const evidence = track.catalog;
  if (
    typeof evidence?.artistCredit === 'string' &&
    evidence.artistCredit.trim() &&
    normalized(evidence.artist) === normalized(song.artist)
  )
    catalog.artistCredit = evidence.artistCredit;
  else if (cached) {
    const credit = cachedArtistCredit(song, track, cached);
    if (credit) catalog.artistCredit = credit;
  }
  return catalog;
}
export function youtubeId(query: string) {
  if (/^[\w-]{11}$/.test(query)) return query;
  try {
    const u = new URL(query);
    if (
      ['www.youtube.com', 'youtube.com', 'music.youtube.com', 'm.youtube.com'].includes(u.hostname)
    ) {
      const id =
        u.searchParams.get('v') ?? u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/)?.[1];
      return id && /^[\w-]{11}$/.test(id) ? id : null;
    }
    if (u.hostname === 'youtu.be' && /^\/[\w-]{11}$/.test(u.pathname)) return u.pathname.slice(1);
  } catch {
    /* Malformed URLs are not supported video identifiers. */
  }
  return null;
}
function validSearchTrack(value: unknown): value is Track {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const t = value as Track;
  return (
    typeof t.id === 'string' &&
    /^[\w-]{11}$/.test(t.id) &&
    typeof t.title === 'string' &&
    typeof t.artist === 'string' &&
    typeof t.image === 'string' &&
    Number.isFinite(t.duration) &&
    t.duration >= 0 &&
    typeof t.live === 'boolean' &&
    typeof t.embeddable === 'boolean' &&
    (t.aiGenerated === undefined || typeof t.aiGenerated === 'boolean') &&
    (t.genres === undefined ||
      (Array.isArray(t.genres) && t.genres.every((genre) => typeof genre === 'string'))) &&
    (t.catalog === undefined ||
      (Boolean(t.catalog) &&
        typeof t.catalog === 'object' &&
        typeof t.catalog.title === 'string' &&
        typeof t.catalog.artist === 'string' &&
        Number.isFinite(t.catalog.duration)))
  );
}
const copySearchTrack = (t: Track): Track => ({
  ...t,
  entryId: randomUUID(),
  ...(t.genres ? { genres: [...t.genres] } : {}),
  ...(t.catalog ? { catalog: { ...t.catalog } } : {}),
});
export type PlaylistImportResult = {
  videos: Track[];
  total?: number;
  skipped: number;
  limited: boolean;
};
/** Failed lookups in a row before the rest of a list is left alone. */
const LIST_FAILURES = 6;
/** What is known about a long list before all of it is matched. */
export type ListProgress = {
  first?: (track: Track) => void;
  /** Songs without a fitting upload, and songs that could not be looked up. */
  skipped?: ((without: number, unchecked: number) => void) | undefined;
};
type SearchResult = {
  tracks: Track[];
  complete: boolean;
  /** Some found videos could not be checked, so a missing song proves nothing. */
  unverified?: boolean;
};
type SearchHydrationProgress = { verified?: (count: number) => void; failed(): void };
const MAX_SEARCH_JOBS = 64;
type StreamSource = { url: string; headers: string; duration: number | undefined };
type RetainedStreamSource = { at: number; source: StreamSource; forStartup?: true };
export type PlaybackSourceMode = 'standard' | 'startup' | 'seek' | 'skip';
const STREAM_SOURCE_TTL_MS = 5 * 60_000;
const FAST_YOUTUBE_SOURCE_MS = 4_000;
const RADIO_MIX_SONGS = 40;
const RADIO_MIX_DETAILS = 15;
const RADIO_MIX_DEADLINE_MS = 15_000;
const RADIO_MIX_DETAILS_DEADLINE_MS = 12_000;
const RADIO_MIX_CACHE_MS = 24 * 3600_000;
const FAST_YOUTUBE_FAILURES = 3;
const FAST_YOUTUBE_PAUSE_MS = 10 * 60_000;
const DIRECT_START_LOOKUP_MS = 6_000;
const DIRECT_START_SOURCE_MS = 15_000;
const YOUTUBE_HLS_FORMAT = 'bestaudio[protocol*=m3u8]';
const YOUTUBE_STREAM_FORMAT = YOUTUBE_HLS_FORMAT + '/bestaudio/best';
const VIDEO_EXTRACT_ARGS = [
  '--no-playlist',
  '--dump-single-json',
  '--skip-download',
  '--js-runtimes',
  'node',
];
// YouTube's HLS playlist needs no player JavaScript challenge. Skipping it saves
// a Node process and about a quarter of the wait before a song can start.
const FAST_YOUTUBE_ARGS = [
  ...VIDEO_EXTRACT_ARGS,
  '--extractor-args',
  'youtube:player_skip=js',
  '-f',
  YOUTUBE_HLS_FORMAT,
];
/** Keep a signed link for seeks only while it outlives the whole recording. */
function streamSourceLifetime(source: StreamSource, now: number) {
  const expires = /[/?&]expire[/=](\d{10})(?=[/&]|$)/.exec(source.url)?.[1];
  if (!expires || !source.duration) return STREAM_SOURCE_TTL_MS;
  const spare = Number(expires) * 1000 - now - source.duration * 1000 - STREAM_SOURCE_TTL_MS;
  return Math.max(STREAM_SOURCE_TTL_MS, spare);
}
const streamSourceTtl = (entry: RetainedStreamSource) =>
  entry.forStartup ? DIRECT_START_SOURCE_MS : streamSourceLifetime(entry.source, entry.at);
function streamSourceKey(track: Track) {
  return JSON.stringify([
    track.source ?? 'youtube',
    track.id,
    track.entryId,
    onYouTube(track) ? null : track.url,
  ]);
}
function isPreview(media: ExtractedMedia) {
  return (
    media.is_preview || (media.full_duration && Number(media.duration) < media.full_duration - 2)
  );
}
function isStreamUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https?:\/\//.test(url);
}
function extractedYouTubeTrack(id: string, video: ExtractedMedia): Track {
  const duration = Number(video.duration) || 0;
  return {
    id,
    genres: metadataGenres(video.description, video.tags),
    music: metadataMusic(undefined, video.categories),
    title: video.title ?? 'YouTube',
    artist: video.artist ?? video.uploader ?? 'YouTube',
    aiGenerated: metadataAiGenerated(
      video.title,
      [video.artist, video.uploader].filter(Boolean).join(' '),
      video.description,
      video.tags,
    ),
    image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    duration,
    live: video.is_live === true,
    embeddable: video.playable_in_embed === true,
    source: 'youtube',
    entryId: randomUUID(),
    ...(video.artist && video.track
      ? { catalog: { ...extractedCatalogArtist(video), title: video.track, duration } }
      : {}),
  };
}
function extractedStreamSource(data: ExtractedMedia, duration: number): StreamSource {
  if (isPreview(data)) throw new UserError('The source only offers a preview.');
  if (!isStreamUrl(data.url)) throw new UserError('The media source has no audio stream.', 502);
  const headers = Object.entries(data.http_headers ?? {})
    .filter(([k, v]) => typeof v === 'string' && !/[\r\n]/.test(k + v))
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join('');
  return {
    url: data.url,
    headers,
    duration: Number.isFinite(data.duration) ? Number(data.duration) : duration,
  };
}
const importObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const unavailablePlaylistEntry = (entry: Record<string, unknown>) =>
  entry.is_unavailable === true ||
  // Flat lists report null when YouTube says nothing about a song. That is not a refusal.
  !['public', 'unlisted'].includes(String(entry.availability ?? 'public')) ||
  (typeof entry.title === 'string' &&
    /^\[?(?:deleted|private|unavailable) video\]?$/i.test(entry.title.trim()));

export class Providers {
  verifyRadioContent = verifyRadioContent;
  searchPage = youtubeSearch;
  store: Store;
  key: string;
  spotifyId: string;
  spotifySecret: string;
  spotifyCatalog: SpotifyCatalog;
  private readonly deezerMetadata: boolean;
  recommendations: Recommendations;
  recommendationStatus = 'artist';
  private searches = new Map<string, ProviderWork<SearchResult>>();
  private searchContinuations = new Map<string, { at: number; ids: string[] }>();
  private videoLookups = new Map<string, ProviderWork<Track | undefined>>();
  // Private same-entry sources for playback. Media URLs never enter the queue or store.
  private streamSources = new Map<string, RetainedStreamSource>();
  audius = new Audius();
  private readonly fastYouTubeStartup: boolean;
  private fastYouTubeFailures = 0;
  private fastYouTubePausedUntil = 0;
  /** The last direct link that the fast method could not start. */
  private fastYouTubeMissed = '';
  constructor(store: Store, env: NodeJS.ProcessEnv = process.env) {
    this.store = store;
    this.key = env.YOUTUBE_API_KEY ?? '';
    this.spotifyId = env.SPOTIFY_CLIENT_ID ?? '';
    this.spotifySecret = env.SPOTIFY_CLIENT_SECRET ?? '';
    this.deezerMetadata = env.DEEZER_METADATA === '1';
    this.fastYouTubeStartup = env.AFTERPARTY_FAST_YOUTUBE_STARTUP !== '0';
    this.spotifyCatalog = new SpotifyCatalog(this.spotifyId, this.spotifySecret);
    this.recommendations = new Recommendations(
      store,
      undefined,
      new OpenCatalog(undefined, {
        agent: contactAgent(env.PUBLIC_SITE_URL ?? '', packageVersion),
      }),
    );
  }
  async youtube<K extends keyof YouTubeResponses>(
    path: K,
    params: Record<string, string>,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const url = new URL('https://www.googleapis.com/youtube/v3/' + path);
    for (const [k, v] of Object.entries({ ...params, key: this.key })) url.searchParams.set(k, v);
    const response = await fetch(url, {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
        : AbortSignal.timeout(12000),
    });
    signal?.throwIfAborted();
    if (!response.ok)
      throw new UserError(
        'YouTube search is temporarily unavailable.',
        response.status === 403 || response.status === 429 ? 429 : 502,
      );
    const value = (await response.json()) as YouTubeResponses[K];
    signal?.throwIfAborted();
    return value;
  }
  async extract(
    args: string[],
    signal?: AbortSignal,
    priority = false,
    profile: ExtractorProfile = 'media',
    onTiming?: (timing: ExtractorTiming) => void,
  ) {
    return runJson<ExtractedMedia>(
      process.env.YTDLP_PATH ?? 'yt-dlp',
      args,
      signal,
      priority,
      profile,
      onTiming,
    );
  }
  async video(
    ids: string[],
    skipUnavailable = false,
    signal?: AbortSignal,
    partial = false,
    progress?: SearchHydrationProgress,
  ): Promise<Track[]> {
    const controller = new AbortController();
    try {
      return await this.videoResults(
        ids,
        skipUnavailable,
        signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        partial,
        progress,
      );
    } finally {
      controller.abort(new UserError('The request was cancelled.', 499));
    }
  }
  private async videoResults(
    ids: string[],
    skipUnavailable: boolean,
    signal: AbortSignal,
    partial: boolean,
    progress?: SearchHydrationProgress,
  ): Promise<Track[]> {
    if (!partial) signal.throwIfAborted();
    if (!ids.length) return [];
    if (ids.some((id) => !/^[\w-]{11}$/.test(id))) throw new UserError('Invalid video ID.');
    const found = new Map<string, Track>(),
      missing: string[] = [];
    for (const id of ids) {
      const cached = this.store.get<{ at: number; track: Track } | null>('metadata:v6:' + id, null);
      if (cached && Date.now() - cached.at < 86400000) found.set(id, cached.track);
      else if (!missing.includes(id)) missing.push(id);
    }
    let verified = progress?.verified
      ? [...found.values()].filter((track) => track.embeddable).length
      : 0;
    for (let index = 0; index < missing.length; index += 50) {
      const batch = missing.slice(index, index + 50);
      if (signal.aborted && partial) break;
      signal.throwIfAborted();
      const owned = new Map<string, ProviderWork<Track | undefined>>();
      const batchController = new AbortController();
      const abandoned = new Map<string, () => void>();
      const pending: [string, Promise<Track | undefined>][] = [];
      const complete = (id: string, value: Track | Error | undefined) => {
        const lookup = owned.get(id);
        if (!lookup) return;
        owned.delete(id);
        lookup.signal.removeEventListener('abort', abandoned.get(id)!);
        abandoned.delete(id);
        if (value instanceof Error) lookup.reject(value);
        else lookup.resolve(value);
      };
      for (const id of batch) {
        // Another caller or earlier batch may have populated this cache while
        // we waited. Reserve only this <=50-ID batch, never a whole playlist.
        if (index > 0) {
          const cached = this.store.get<{ at: number; track: Track } | null>(
            'metadata:v6:' + id,
            null,
          );
          if (cached && Date.now() - cached.at < 86400000) {
            found.set(id, cached.track);
            continue;
          }
        }
        let lookup = this.videoLookups.get(id);
        if (!lookup) {
          if (this.videoLookups.size >= 128) {
            pending.push([
              id,
              Promise.reject(new UserError('The music source is busy. Try again shortly.', 503)),
            ]);
            continue;
          }
          // Search/import subscribers own their deadlines. Metadata queued
          // inside a batch must retain the adapter's per-execution budget.
          const shared = new ProviderWork<Track | undefined>(null, () => {
            if (this.videoLookups.get(id) === shared) this.videoLookups.delete(id);
          });
          owned.set(id, shared);
          const abandon = () => {
            owned.delete(id);
            abandoned.delete(id);
            if (!owned.size) batchController.abort(shared.signal.reason);
          };
          abandoned.set(id, abandon);
          shared.signal.addEventListener('abort', abandon, { once: true });
          this.videoLookups.set(id, shared);
          lookup = shared;
        }
        pending.push([id, lookup.wait(signal)]);
      }
      if (owned.size)
        void this.hydrateVideoBatch(
          [...owned.keys()],
          complete,
          batchController.signal,
          (id) => owned.get(id)?.signal,
        ).catch((error) => {
          for (const id of owned.keys())
            complete(id, error instanceof Error ? error : new Error(String(error)));
        });
      await Promise.all(
        pending.map(async ([id, lookup]) => {
          try {
            const track = await lookup;
            if (track) {
              found.set(id, track);
              if (track.embeddable) progress?.verified?.(++verified);
            }
          } catch (error) {
            if ((signal.aborted && !partial) || !skipUnavailable) throw error;
            progress?.failed();
          }
        }),
      );
    }
    if (!partial) signal.throwIfAborted();
    return ids
      .map((id) => found.get(id))
      .filter((t): t is Track => Boolean(t))
      .map((t) => ({
        ...t,
        entryId: randomUUID(),
        ...(t.genres ? { genres: [...t.genres] } : {}),
        ...(t.catalog ? { catalog: { ...t.catalog } } : {}),
      }));
  }
  /** A shared batch contains raw per-ID outcomes; caller strictness stays outside. */
  private async hydrateVideoBatch(
    batch: string[],
    complete: (id: string, value: Track | Error | undefined) => void,
    signal: AbortSignal,
    active: (id: string) => AbortSignal | undefined,
  ): Promise<void> {
    const found = new Map<string, Track>();
    const remember = (track: Track) => {
      signal.throwIfAborted();
      if (!active(track.id)) return;
      this.store.cache('metadata:v6:' + track.id, { at: Date.now(), track });
      found.set(track.id, track);
    };
    try {
      const data = await this.youtube(
        'videos',
        {
          id: batch.join(','),
          part: 'snippet,contentDetails,status',
        },
        signal,
      );
      signal.throwIfAborted();
      for (const v of data.items ?? []) {
        if (!active(v.id)) continue;
        const parts = String(v.contentDetails.duration).match(
          /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/,
        );
        remember({
          id: v.id,
          genres: metadataGenres(v.snippet.description, v.snippet.tags),
          music: metadataMusic(v.snippet.categoryId),
          title: decode(v.snippet.title),
          artist: decode(v.snippet.channelTitle),
          aiGenerated: metadataAiGenerated(
            decode(v.snippet.title),
            decode(v.snippet.channelTitle),
            v.snippet.description,
            v.snippet.tags,
            v.status.containsSyntheticMedia,
          ),
          image: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
          duration: parts
            ? Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0)
            : 0,
          live: v.snippet.liveBroadcastContent === 'live',
          // An age-restricted video needs a login, so it can be neither shown nor streamed.
          embeddable:
            v.status.embeddable !== false &&
            v.contentDetails.contentRating?.ytRating !== 'ytAgeRestricted',
          entryId: randomUUID(),
          source: 'youtube',
        });
      }
      for (const id of batch) complete(id, found.get(id));
    } catch {
      signal.throwIfAborted();
      await mapLimited(batch, 3, async (id) => {
        signal.throwIfAborted();
        const item = active(id);
        if (!item || item.aborted) return;
        const itemSignal = AbortSignal.any([signal, item]);
        try {
          const url = 'https://www.youtube.com/watch?v=' + id;
          let v: ExtractedMedia;
          try {
            // Metadata still comes from full video/player responses. Avoid
            // resolving audio formats until playback actually needs a stream.
            v = await this.extract(
              [
                ...VIDEO_EXTRACT_ARGS,
                '--extractor-args',
                'youtube:player_skip=js;skip=hls,dash',
                '--no-ignore-no-formats-error',
                url,
              ],
              itemSignal,
              false,
              'metadata',
            );
          } catch (error) {
            // Some playable videos have only JS-dependent formats. Preserve
            // their full fallback without retrying private/network/deadline errors.
            itemSignal.throwIfAborted();
            if (!active(id) || !(error instanceof ExtractorFormatError)) throw error;
            v = await this.extract([...VIDEO_EXTRACT_ARGS, url], itemSignal);
          }
          remember(extractedYouTubeTrack(id, v));
          complete(id, found.get(id));
        } catch (error) {
          complete(id, error instanceof Error ? error : new Error(String(error)));
        }
      });
    }
  }
  async search(
    query: string,
    count = 30,
    musicOnly = false,
    signal?: AbortSignal,
    onUnverified?: () => void,
    pageUse?: PageUse | null,
  ): Promise<Track[]> {
    const result = await this.searchResult(query, count, musicOnly, signal, pageUse);
    if (result.unverified) onUnverified?.();
    return result.tracks;
  }
  /**
   * Names to choose from while somebody types. The chosen video is checked when it is added.
   * Half-typed words never use up the daily API searches or start the extractor.
   */
  async suggest(query: string, count = 5): Promise<Pick<Track, 'id' | 'title' | 'artist'>[]> {
    const page = await this.searchPage.find(query, 'typing').catch(() => []);
    return rankMusicSearch(
      query,
      page.map((entry) => ({
        ...entry,
        embeddable: true,
        aiGenerated: metadataAiGenerated(entry.title, entry.artist),
      })),
    ).slice(0, count);
  }
  async searchResult(
    query: string,
    count = 30,
    musicOnly = false,
    signal?: AbortSignal,
    /** Null leaves the result page out, for long imports. */
    pageUse: PageUse | null = musicOnly ? 'radio' : 'search',
  ): Promise<SearchResult> {
    signal?.throwIfAborted();
    query = query.trim();
    if (
      !query ||
      query.length > 2000 ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 50 ||
      typeof musicOnly !== 'boolean'
    )
      throw new UserError('Invalid music search.');
    const key =
        (musicOnly ? 'search:v8:music:' : MANUAL_MUSIC_SEARCH_CACHE_PREFIX) +
        JSON.stringify([query.trim().normalize('NFKC').toLowerCase(), count, musicOnly]),
      cached = this.store.get<{ at: number; tracks: Track[]; unverified?: boolean } | null>(
        key,
        null,
      );
    const now = Date.now();
    if (
      cached &&
      Number.isFinite(cached.at) &&
      cached.at <= now &&
      Array.isArray(cached.tracks) &&
      now - cached.at <
        (cached.tracks.length ? MUSIC_SEARCH_CACHE_MS : EMPTY_MUSIC_SEARCH_CACHE_MS) &&
      (cached.tracks.length > 0 || !musicOnly) &&
      cached.tracks.length <= count &&
      cached.tracks.every(validSearchTrack) &&
      new Set(cached.tracks.map((track) => track.id)).size === cached.tracks.length
    )
      return {
        tracks: cached.tracks.map(copySearchTrack),
        complete: true,
        ...(cached.unverified ? { unverified: true } : {}),
      };
    let lookup = this.searches.get(key);
    if (!lookup) {
      if (this.searches.size >= MAX_SEARCH_JOBS)
        throw new UserError('The music source is busy. Try again shortly.', 503);
      const retained = this.searchContinuations.get(key);
      const continuation =
        retained && retained.at <= now && now - retained.at < CORE_SEARCH_RETRY_MS
          ? retained
          : undefined;
      if (!continuation) this.searchContinuations.delete(key);
      const shared = new ProviderWork<SearchResult>(CORE_SEARCH_DEADLINE_MS, () => {
        if (this.searches.get(key) === shared) this.searches.delete(key);
      });
      lookup = shared;
      // Coalesce bursts and bound the number of distinct provider lookups in flight.
      this.searches.set(key, lookup);
      shared.run(async (signal) => {
        const hydration = new AbortController();
        // One soft cutoff from search start, not a new budget for each ID.
        const timer = setTimeout(() => hydration.abort(), CORE_SEARCH_RESULTS_MS);
        let tail: ReturnType<typeof setTimeout> | undefined;
        let metadataFailed = false;
        const onVerified = (verified: number) => {
          if (verified >= CORE_SEARCH_FIRST_PAGE_SIZE && tail === undefined)
            tail = setTimeout(() => hydration.abort(), CORE_SEARCH_TAIL_MS);
        };
        try {
          const ids =
            continuation?.ids ??
            (await this.discoverSearchIds(query, count, musicOnly, signal, pageUse));
          const partial = !musicOnly;
          const verified = await this.video(
            ids,
            true,
            partial ? AbortSignal.any([signal, hydration.signal]) : signal,
            partial,
            partial
              ? {
                  verified:
                    !continuation && count > CORE_SEARCH_FIRST_PAGE_SIZE ? onVerified : undefined,
                  failed: () => {
                    metadataFailed = true;
                  },
                }
              : {
                  failed: () => {
                    metadataFailed = true;
                  },
                },
          );
          signal.throwIfAborted();
          const complete = !partial || (!hydration.signal.aborted && !metadataFailed);
          // The result page has no filters. Radio and matching get playable music when there is
          // any, and a person sees what cannot be shown after what can.
          const fitting = verified.filter((track) => track.embeddable && track.music !== false),
            ranked = rankMusicSearch(query, verified),
            tracks = (
              musicOnly
                ? fitting.length
                  ? fitting
                  : verified
                : [
                    ...ranked.filter((track) => track.embeddable),
                    ...ranked.filter((track) => !track.embeddable),
                  ]
            ).slice(0, count);
          const unverified = musicOnly && metadataFailed ? { unverified: true } : {};
          if (complete) {
            this.searchContinuations.delete(key);
            // Only empty discovery proves a negative cache entry is safe.
            if (tracks.length || (!ids.length && partial))
              this.store.cache(key, { at: Date.now(), tracks, ...unverified });
          } else if (!continuation && ids.length) {
            // Preserve the candidate order across a retry. Provider rankings can change
            // between requests. Keep only IDs in memory and write only completed results to the cache.
            this.searchContinuations.set(key, { at: Date.now(), ids });
            if (this.searchContinuations.size > MAX_SEARCH_JOBS)
              this.searchContinuations.delete(this.searchContinuations.keys().next().value!);
          }
          if (!complete && hydration.signal.aborted && ids.length && !tracks.length)
            throw new UserError('The music source took too long. Try again shortly.', 504);
          return { tracks, complete, ...unverified };
        } finally {
          clearTimeout(timer);
          clearTimeout(tail);
        }
      });
    }
    const result = await lookup.wait(signal);
    return {
      tracks: result.tracks.map(copySearchTrack),
      complete: result.complete,
      ...(result.unverified ? { unverified: true } : {}),
    };
  }
  private async discoverSearchIds(
    query: string,
    count: number,
    musicOnly: boolean,
    signal: AbortSignal,
    pageUse: PageUse | null,
  ): Promise<string[]> {
    const page = pageUse ? await this.searchPage.find(query, pageUse).catch(() => []) : [];
    signal.throwIfAborted();
    // With a key, one request covers the details of a few extra videos to choose among.
    if (page.length)
      return page.slice(0, Math.min(50, count + (this.key ? 10 : 0))).map((entry) => entry.id);
    let ids: string[];
    try {
      const data = await this.youtube(
        'search',
        {
          q: query,
          type: 'video',
          maxResults: String(count),
          videoEmbeddable: 'true',
          part: 'snippet',
          safeSearch: 'moderate',
          ...(musicOnly ? { videoCategoryId: '10' } : {}),
        },
        signal,
      );
      signal.throwIfAborted();
      ids = data.items.map((i) => i.id.videoId);
    } catch {
      signal.throwIfAborted();
      if (this.searchPage.refused)
        throw new UserError('YouTube search needs a break. Try again later, or paste a link.', 503);
      const data = await this.extract(
        ['--flat-playlist', '--dump-single-json', '--skip-download', `ytsearch${count}:${query}`],
        signal,
      );
      signal.throwIfAborted();
      ids = (data.entries ?? [])
        .map((t) => t?.id)
        .filter((id): id is string => typeof id === 'string' && /^[\w-]{11}$/.test(id));
    }
    return [
      ...new Set(
        ids.filter((id): id is string => typeof id === 'string' && /^[\w-]{11}$/.test(id)),
      ),
    ].slice(0, count);
  }
  private async importSongs(
    source: SpotifyLoadSummary,
    signal: AbortSignal,
  ): Promise<PlaylistImportResult> {
    signal.throwIfAborted();
    const items = source.items.slice(0, 500),
      results = new Array<Track | undefined>(items.length);
    let next = 0;
    // Await all raw work before returning, even if a dependency ignores cancellation.
    await Promise.all(
      Array.from({ length: Math.min(3, items.length) }, async () => {
        while (!signal.aborted && next < items.length) {
          const index = next++;
          try {
            signal.throwIfAborted();
            const found = await this.matchSong(items[index]);
            signal.throwIfAborted();
            if (
              validSearchTrack(found) &&
              found.embeddable &&
              (found.source === undefined || found.source === 'youtube')
            )
              results[index] = copySearchTrack(found);
          } catch {
            if (signal.aborted) return;
          }
        }
      }),
    );
    signal.throwIfAborted();
    const seen = new Set<string>(),
      videos = results.filter((track): track is Track => {
        if (!track || seen.has(track.id)) return false;
        seen.add(track.id);
        return true;
      });
    return {
      videos,
      ...(source.total !== undefined ? { total: source.total } : {}),
      skipped: source.skipped + items.length - videos.length,
      limited: source.limited || source.items.length > 500,
    };
  }
  /** Metadata-only import. Its 500-entry budget is independent of ordinary queue settings. */
  async importPlaylist(
    input: string | ListedSong[],
    signal: AbortSignal,
  ): Promise<PlaylistImportResult> {
    signal.throwIfAborted();
    if (typeof input !== 'string')
      return this.importSongs({ items: input, skipped: 0, limited: false }, signal);
    let ref = normalizePlaylistUrl(input);
    if (new URL(ref.url).hostname === 'spotify.link') {
      const expanded = await expandSpotifyLink(ref.url, fetch, signal);
      signal.throwIfAborted();
      ref = normalizePlaylistUrl(expanded);
      if (ref.source !== 'spotify' || new URL(ref.url).hostname !== 'open.spotify.com')
        throw new UserError('Invalid Spotify playlist URL.');
    }
    if (ref.source === 'apple') {
      const items = await loadApple(appleRef(ref.url)!, 200);
      return this.importSongs({ items, total: items.length, skipped: 0, limited: false }, signal);
    }
    if (ref.source === 'spotify') {
      const spotify = spotifyRef(ref.url);
      if (!spotify || !['playlist', 'album'].includes(spotify.kind))
        throw new UserError('Invalid Spotify playlist URL.');
      return this.importSongs(
        await this.spotifyCatalog.loadWithSummary(spotify.kind, spotify.id, 500, signal),
        signal,
      );
    }
    const ids: string[] = [],
      seen = new Set<string>();
    let skipped = 0,
      total: number | undefined,
      limited = false;
    const remember = (value: unknown, unavailable = false) => {
      if (
        unavailable ||
        typeof value !== 'string' ||
        !/^[A-Za-z0-9_-]{11}$/.test(value) ||
        seen.has(value)
      ) {
        skipped++;
        return;
      }
      seen.add(value);
      ids.push(value);
    };
    try {
      if (!this.key) throw new UserError('YouTube API access is not configured.');
      const playlistId = new URL(ref.url).searchParams.get('list')!,
        visited = new Set<string>();
      let page = '',
        entries = 0;
      do {
        signal.throwIfAborted();
        visited.add(page);
        const data = importObject(
          await this.youtube(
            'playlistItems',
            {
              playlistId,
              part: 'contentDetails,snippet,status',
              maxResults: '50',
              ...(page ? { pageToken: page } : {}),
            },
            signal,
          ),
        );
        signal.throwIfAborted();
        if (!data || !Array.isArray(data.items) || data.items.length > 50)
          throw new UserError('Invalid YouTube playlist response.');
        const count = importObject(data.pageInfo)?.totalResults;
        if (
          total === undefined &&
          typeof count === 'number' &&
          Number.isSafeInteger(count) &&
          count >= 0
        )
          total = count;
        for (const raw of data.items) {
          const item = importObject(raw),
            snippet = importObject(item?.snippet),
            status = importObject(item?.status);
          entries++;
          remember(
            importObject(item?.contentDetails)?.videoId,
            !item ||
              status?.privacyStatus === 'private' ||
              Boolean(snippet && unavailablePlaylistEntry(snippet)),
          );
        }
        if (
          data.nextPageToken !== undefined &&
          (typeof data.nextPageToken !== 'string' ||
            data.nextPageToken.length > 512 ||
            /[\p{Cc}\p{Cf}]/u.test(data.nextPageToken))
        )
          throw new UserError('Invalid YouTube playlist page.');
        page = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
        if (page && (entries >= 500 || visited.has(page) || visited.size >= 10)) {
          limited = true;
          break;
        }
      } while (page);
      limited ||= total !== undefined && total > entries;
    } catch {
      signal.throwIfAborted();
      ids.length = 0;
      seen.clear();
      skipped = 0;
      total = undefined;
      const raw = await this.extract(
        [
          '--flat-playlist',
          '--dump-single-json',
          '--skip-download',
          '--ignore-config',
          '--no-cache-dir',
          '--js-runtimes',
          'node',
          '--playlist-end',
          '501',
          '--',
          ref.url,
        ],
        signal,
      );
      signal.throwIfAborted();
      const data = importObject(raw);
      if (!data || !Array.isArray(data.entries))
        throw new UserError('The playlist is unavailable.', 502);
      const count = data.playlist_count;
      if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) total = count;
      limited =
        data.entries.length > 500 ||
        (total !== undefined && total > Math.min(data.entries.length, 500));
      for (const raw of data.entries.slice(0, 500)) {
        const entry = importObject(raw);
        remember(entry?.id, !entry || unavailablePlaylistEntry(entry));
      }
    }
    const found = new Map<string, Track>();
    for (let index = 0; index < ids.length; index += 50) {
      signal.throwIfAborted();
      const batch = ids.slice(index, index + 50),
        requested = new Set(batch);
      const tracks = await this.video(batch, true, signal);
      signal.throwIfAborted();
      for (const track of tracks)
        if (
          validSearchTrack(track) &&
          requested.has(track.id) &&
          track.embeddable &&
          (track.source === undefined || track.source === 'youtube') &&
          !found.has(track.id)
        )
          found.set(track.id, copySearchTrack(track));
    }
    const videos = ids.map((id) => found.get(id)).filter((track): track is Track => Boolean(track));
    return {
      videos,
      ...(total !== undefined ? { total } : {}),
      skipped: skipped + ids.length - videos.length,
      limited,
    };
  }
  private async prepareDirectStart(id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.key || this.videoLookups.has(id)) return;
    const cached = this.store.get<{ at: number } | null>('metadata:v6:' + id, null);
    if (cached && Date.now() - cached.at < 86400000) return;

    const deadline = AbortSignal.timeout(DIRECT_START_LOOKUP_MS);
    const fast = this.fastYouTubeReady();
    if (fast) this.fastYouTubeMissed = id;
    try {
      const request = signal ? AbortSignal.any([deadline, signal]) : deadline;
      const data = await this.extract(
        [
          ...(fast ? FAST_YOUTUBE_ARGS : [...VIDEO_EXTRACT_ARGS, '-f', YOUTUBE_STREAM_FORMAT]),
          'https://www.youtube.com/watch?v=' + id,
        ],
        request,
        true,
        fast ? 'metadata' : 'media',
      );
      signal?.throwIfAborted();
      if (
        deadline.aborted ||
        data.id !== id ||
        data.is_live !== false ||
        data.playable_in_embed !== true ||
        !Number.isFinite(data.duration) ||
        Number(data.duration) <= 0 ||
        typeof data.title !== 'string' ||
        !data.title.trim() ||
        (data.availability !== undefined && !['public', 'unlisted'].includes(data.availability)) ||
        isPreview(data) ||
        !isStreamUrl(data.url)
      )
        return;
      const track = extractedYouTubeTrack(id, data);
      const source = extractedStreamSource(data, track.duration);
      const at = Date.now();
      if (fast) {
        this.fastYouTubeMissed = '';
        this.noteFastYouTube(true);
      }
      return {
        track,
        prime: () =>
          this.retainStreamSource(streamSourceKey(track), { at, source, forStartup: true }),
      };
    } catch (error) {
      signal?.throwIfAborted();
      if (deadline.aborted || (error instanceof UserError && error.status === 502)) return;
      throw error;
    }
  }
  async resolve(
    query: string,
    offerStartupSource?: (prime: () => void) => void,
    signal?: AbortSignal,
    onList?: ListProgress,
  ): Promise<Track[]> {
    query = query.trim();
    if (!query || query.length > 2000) throw new UserError('Enter a search or a valid music link.');
    if (/^https:\/\/spotify\.link\//i.test(query)) query = await expandSpotifyLink(query);
    const id = youtubeId(query);
    if (id) {
      if (offerStartupSource) {
        const prepared = await this.prepareDirectStart(id, signal);
        if (prepared) {
          offerStartupSource(prepared.prime);
          return [prepared.track];
        }
      }
      return this.video([id], false, signal);
    }
    try {
      const url = new URL(query);
      const playlist = url.searchParams.get('list');
      if (
        ['youtube.com', 'www.youtube.com', 'music.youtube.com'].includes(url.hostname) &&
        playlist &&
        /^[\w-]{10,100}$/.test(playlist)
      ) {
        const ids: string[] = [];
        let page = '';
        do {
          const data = await this.youtube('playlistItems', {
            playlistId: playlist,
            part: 'contentDetails',
            maxResults: '50',
            ...(page ? { pageToken: page } : {}),
          });
          ids.push(...data.items.map((i) => i.contentDetails.videoId));
          page = data.nextPageToken ?? '';
        } while (page && ids.length < this.store.settings().playlistLimit);
        const tracks: Track[] = [];
        for (let i = 0; i < Math.min(ids.length, this.store.settings().playlistLimit); i += 50)
          tracks.push(
            ...(await this.video(
              ids.slice(i, Math.min(i + 50, this.store.settings().playlistLimit)),
            )),
          );
        return tracks;
      }
    } catch (error) {
      if (error instanceof UserError) throw error;
    }
    const spotify = spotifyRef(query);
    if (spotify) {
      return this.matchList(await this.spotify(spotify.kind, spotify.id), onList);
    }
    const deezer = deezerRef(query),
      deezerSharing = deezerShareUrl(query);
    if (deezer || deezerSharing) {
      if (!this.deezerMetadata)
        throw new UserError('Deezer link matching is not enabled for this installation.');
      const ref = deezer ?? (await expandDeezerLink(deezerSharing!));
      return this.matchList(
        await loadDeezer(ref, Math.min(500, this.store.settings().playlistLimit)),
        onList,
      );
    }
    if (isAppleMusic(query)) {
      const apple = appleRef(query);
      if (!apple)
        throw new UserError(
          'Use a link to a song or an album on Apple Music. Its playlists cannot be read.',
        );
      return this.matchList(await loadApple(apple, this.store.settings().playlistLimit), onList);
    }
    if (soundcloudUrl(query) || /^sc(?:search)?:/i.test(query))
      return this.soundcloud(query, this.store.settings().playlistLimit);
    if (audiusUrl(query)) return this.audius.resolve(query, this.store.settings().playlistLimit);
    const onAudius = /^(?:au|audius):\s*(.+)$/i.exec(query)?.[1];
    if (onAudius) {
      const found = await this.audius.search(onAudius, 1, signal);
      if (!found.length) throw new UserError('No results on Audius. Try another search.');
      return found;
    }
    if (/^https?:\/\//.test(query))
      throw new UserError(
        this.deezerMetadata
          ? 'Use a YouTube, Spotify, Apple Music, Deezer, SoundCloud or Audius link.'
          : 'Use a YouTube, Spotify, Apple Music, SoundCloud or Audius link.',
      );
    const audio = /\b(live|video|konsert|concert)\b/i.test(query) ? query : query + ' audio';
    const found = await this.search(audio, 5);
    if (!found[0]) throw new UserError('No results. Try another search.');
    return [found[0]];
  }
  private soundcloud(query: string, limit: number, searchCount?: number) {
    return resolveSoundcloud(
      query,
      limit,
      (args) => runJson<ExtractedMedia>(process.env.YTDLP_PATH ?? 'yt-dlp', args),
      searchCount,
    );
  }
  private retainedStreamSource(track: Track, key: string, now: number) {
    if (track.live) return;
    const retained = this.streamSources.get(key);
    if (retained && now >= retained.at && now - retained.at < streamSourceTtl(retained))
      return retained;
  }
  hasReusableStreamSource(track: Track) {
    const retained = this.retainedStreamSource(track, streamSourceKey(track), Date.now());
    return retained !== undefined && !retained.forStartup;
  }
  private fastYouTubeReady() {
    return this.fastYouTubeStartup && Date.now() >= this.fastYouTubePausedUntil;
  }
  /**
   * A YouTube change must not add the fast attempt's wait to every song. A song
   * counts as a failure only when the standard method could load it.
   */
  private noteFastYouTube(worked: boolean) {
    this.fastYouTubeFailures = worked ? 0 : this.fastYouTubeFailures + 1;
    if (this.fastYouTubeFailures < FAST_YOUTUBE_FAILURES) return;
    this.fastYouTubeFailures = 0;
    this.fastYouTubePausedUntil = Date.now() + FAST_YOUTUBE_PAUSE_MS;
  }
  private retainStreamSource(key: string, entry: RetainedStreamSource) {
    this.streamSources.set(key, entry);
    while (this.streamSources.size > 2)
      this.streamSources.delete(this.streamSources.keys().next().value!);
  }
  async stream(
    track: Track,
    signal: AbortSignal,
    mode: PlaybackSourceMode = 'standard',
    onTiming?: (timing: ExtractorTiming) => void,
  ): Promise<StreamSource> {
    if (signal.aborted) throw new UserError('The request was cancelled.');
    const key = streamSourceKey(track);
    const now = Date.now();
    for (const [entry, retained] of this.streamSources)
      if (now < retained.at || now - retained.at >= streamSourceTtl(retained))
        this.streamSources.delete(entry);
    const retained = this.retainedStreamSource(track, key, now);
    if (
      retained &&
      (retained.forStartup ? mode === 'startup' : mode === 'seek' || mode === 'skip')
    ) {
      this.streamSources.delete(key);
      this.retainStreamSource(key, { at: retained.at, source: retained.source });
      return { ...retained.source };
    }
    if (track.source === 'audius')
      return { url: audiusStream(track.id), headers: '', duration: track.duration };
    // A fresh playback/recovery attempt must not leave an old source available
    // as a fallback when its replacement fails validation or extraction.
    this.streamSources.delete(key);
    const target =
      track.source === 'soundcloud' ? track.url : `https://www.youtube.com/watch?v=${track.id}`;
    let data: ExtractedMedia | undefined;
    let timing: ExtractorTiming | undefined;
    let missed = track.source !== 'soundcloud' && this.fastYouTubeMissed === track.id;
    if (missed) this.fastYouTubeMissed = '';
    const recordTiming = onTiming
      ? (measurement: ExtractorTiming) => {
          timing = measurement;
        }
      : undefined;
    if (
      !missed &&
      this.fastYouTubeReady() &&
      (mode === 'startup' || mode === 'skip') &&
      track.source !== 'soundcloud' &&
      !track.live &&
      Number.isFinite(track.duration) &&
      track.duration > 0
    ) {
      const deadline = AbortSignal.timeout(FAST_YOUTUBE_SOURCE_MS);
      try {
        const candidate = await this.extract(
          [...FAST_YOUTUBE_ARGS, target!],
          AbortSignal.any([signal, deadline]),
          true,
          'metadata',
          recordTiming,
        );
        this.noteFastYouTube(true);
        if (
          !deadline.aborted &&
          candidate.id === track.id &&
          candidate.is_live === false &&
          Number.isFinite(candidate.duration) &&
          Number(candidate.duration) > 0 &&
          (candidate.protocol === 'm3u8' || candidate.protocol === 'm3u8_native') &&
          !isPreview(candidate) &&
          isStreamUrl(candidate.url)
        )
          data = candidate;
      } catch (error) {
        // Capacity errors and user cancellation must not enqueue a second request.
        if (
          signal.aborted ||
          (!deadline.aborted && !(error instanceof UserError && error.status === 502))
        )
          throw error;
        missed = true;
      }
    }
    if (signal.aborted) throw new UserError('The request was cancelled.');
    if (!data) {
      timing = undefined;
      data = await this.extract(
        [
          ...VIDEO_EXTRACT_ARGS,
          '-f',
          track.source === 'soundcloud' ? 'bestaudio/best' : YOUTUBE_STREAM_FORMAT,
          target!,
        ],
        signal,
        true,
        'media',
        recordTiming,
      );
      if (missed) this.noteFastYouTube(false);
    }
    if (signal.aborted) throw new UserError('The request was cancelled.');
    const source = extractedStreamSource(data, track.duration);
    if (!track.live && !data.is_live)
      this.retainStreamSource(key, { at: Date.now(), source: { ...source } });
    if (timing) onTiming?.(timing);
    return source;
  }
  /**
   * One flat lookup of YouTube Music's mix replaces several searches per pick.
   * Searches cost 100 units of a 10,000 unit daily API quota; a busy evening
   * used it up and left radio with only the seed's own artist.
   */
  private async youtubeMix(seed: Track, eligible: (entry: Track) => boolean): Promise<Track[]> {
    if ((seed.source ?? 'youtube') !== 'youtube' || !/^[\w-]{11}$/.test(seed.id)) return [];
    const key = 'radio-mix:v1:' + seed.id;
    const cached = this.store.get<{ at: number; entries: Track[] } | null>(key, null);
    let entries = cached && Date.now() - cached.at < RADIO_MIX_CACHE_MS ? cached.entries : null;
    if (!entries) {
      const data = await this.extract(
        [
          '--flat-playlist',
          '--dump-single-json',
          '--skip-download',
          '--playlist-end',
          String(RADIO_MIX_SONGS),
          `https://music.youtube.com/watch?v=${seed.id}&list=RDAMVM${seed.id}`,
        ],
        AbortSignal.timeout(RADIO_MIX_DEADLINE_MS),
        false,
        'metadata',
      );
      const seen = new Set([seed.id]);
      entries = [];
      for (const raw of data.entries ?? []) {
        const entry = importObject(raw);
        const id = entry?.id;
        if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id) || seen.has(id)) continue;
        if (typeof entry?.title !== 'string' || unavailablePlaylistEntry(entry)) continue;
        seen.add(id);
        const artist = entry.channel ?? entry.uploader;
        entries.push({
          id,
          entryId: id,
          title: entry.title,
          artist: typeof artist === 'string' ? artist : '',
          duration: Number(entry.duration) || 0,
          image: '',
          live: false,
          embeddable: true,
          source: 'youtube',
        });
      }
      // An empty mix may only be a passing answer, so it is asked for again.
      if (entries.length) this.store.cache(key, { at: Date.now(), entries });
    }
    const ids = entries
      .filter(eligible)
      .slice(0, RADIO_MIX_DETAILS)
      .map((entry) => entry.id);
    // Without API quota every detail is its own lookup. Use those that arrive in time.
    return ids.length
      ? this.video(ids, true, AbortSignal.timeout(RADIO_MIX_DETAILS_DEADLINE_MS), true)
      : [];
  }
  /** Neighbours without a usable mix, and until when they are left alone. */
  private emptyMixes = new Map<string, number>();
  /**
   * The mixes of the first songs in the chosen song's own mix. One hop and never further,
   * and at most one new lookup for each pick.
   */
  private async widerMix(seed: Track, eligible: (entry: Track) => boolean): Promise<Track[]> {
    const mix = (id: string) =>
        this.store.get<{ at: number; entries: Track[] } | null>('radio-mix:v1:' + id, null),
      now = Date.now();
    if (this.emptyMixes.size > 500) this.emptyMixes.clear();
    const skips = this.store.get<Record<string, number>>('radio-skips', {});
    for (const entry of (mix(seed.id)?.entries ?? [])
      .filter((item) => !skips[item.id])
      .slice(0, 5)) {
      if ((this.emptyMixes.get(entry.id) ?? 0) > now) continue;
      const known = now - (mix(entry.id)?.at ?? -Infinity) < RADIO_MIX_CACHE_MS;
      let found: Track[];
      try {
        found = await this.youtubeMix(entry, eligible);
        if (!known && !mix(entry.id)) this.emptyMixes.set(entry.id, now + 3600000);
      } catch (error) {
        this.emptyMixes.set(entry.id, now + 600000);
        throw error;
      }
      if (found.length || !known) return found;
    }
    return [];
  }
  /** Related-song discovery shared by Discord radio and website rooms. */
  radioCatalog(): RadioCatalog {
    return {
      mix: (original, eligible) => this.youtubeMix(original, eligible),
      widerMix: (original, eligible) => this.widerMix(original, eligible),
      similar: (original, alreadyKnown) => this.recommendations.similar(original, alreadyKnown),
      topTracks: (original) => this.recommendations.topTracks(original),
      match: (song) => this.matchSong(song, 'radio'),
      unplayableSongs:
        this.unplayableSongs.size > 2000
          ? (this.unplayableSongs.clear(), this.unplayableSongs)
          : this.unplayableSongs,
      deferredSongs:
        this.deferredSongs.size > 2000
          ? (this.deferredSongs.clear(), this.deferredSongs)
          : this.deferredSongs,
      concert: (seed, recent, excluded) =>
        selectConcertRadio({
          seed,
          recent,
          excluded,
          search: (query) => this.search(query, 10, false),
          library: {
            ...festivalLibrary,
            load: (ids) =>
              this.video(ids, true, AbortSignal.timeout(RADIO_MIX_DETAILS_DEADLINE_MS), true),
          },
          relatedPerformers: (names) => this.recommendations.relatedPerformers(names),
          verifyContent: this.verifyRadioContent,
          barren: this.barrenPerformers,
        }),
    };
  }
  /** One song without an upload does not take the rest of its list along. */
  private async matchList(items: CatalogSong[], onList?: ListProgress): Promise<Track[]> {
    // One song may ask the result page, which costs no daily search. A long list may not.
    if (items.length === 1) {
      try {
        return [await this.matchSong(items[0], 'link')];
      } catch (error) {
        const elsewhere =
          error instanceof NoMatchError ? await this.matchElsewhere(items[0], true) : null;
        if (elsewhere) return [elsewhere];
        throw error;
      }
    }
    let failure: unknown,
      outage: unknown,
      without = 0,
      failuresInRow = 0;
    const found = await mapLimited(items, 3, async (item) => {
      // A source that is down does not get the rest of a long list as well.
      if (failuresInRow >= LIST_FAILURES) return;
      try {
        const track = await this.matchSong(item);
        failuresInRow = 0;
        if (item === items[0]) onList?.first?.(track);
        return track;
      } catch (error) {
        if (error instanceof NoMatchError) {
          failuresInRow = 0;
          const elsewhere = await this.matchElsewhere(item, false);
          if (elsewhere) return elsewhere;
          without++;
          failure ??= error;
        } else {
          failuresInRow++;
          outage ??= error;
        }
      }
    });
    const tracks = found.filter((track) => track !== undefined);
    if (!tracks.length && (outage ?? failure)) throw outage ?? failure;
    if (tracks.length < items.length)
      onList?.skipped?.(without, items.length - tracks.length - without);
    return tracks;
  }
  /**
   * A song that YouTube does not have can still be on Audius or SoundCloud. Anyone can upload
   * there, so the account must carry the artist's name, and Audius must have confirmed it. SoundCloud needs the slow extractor and is
   * asked for one song at a time, never for each song in a list.
   */
  private async matchElsewhere(song: CatalogSong, alone: boolean): Promise<Track | null> {
    const query = `${song.artists?.[0] ?? song.artist} ${catalogTitle(song.title)}`,
      artist = normalized(song.artists?.[0] ?? song.artist).replace(/ /g, '');
    for (const search of [
      () => this.audius.search(query, 10, undefined, true),
      ...(alone ? [() => this.soundcloud(`sc:${query}`, 5, 5)] : []),
    ]) {
      const found = (await search().catch(() => [])).find(
        (track) => channelName(track.artist) === artist && scoreMatch(song, track) >= 0.85,
      );
      if (found) return { ...found, catalog: song };
    }
    return null;
  }
  /** Radio only takes uploads that also pass its own recording check. */
  async matchSong(input: CatalogSong, use: 'list' | 'link' | 'radio' = 'list'): Promise<Track> {
    const forRadio = use === 'radio';
    let song = input;
    const enrich = async () => {
      if (!song.id || song.isrc) return false;
      try {
        song = await this.spotifyCatalog.enrich(song);
      } catch {
        /* Metadata already sufficient for a strict fallback match. */
      }
      return Boolean(song.isrc);
    };
    // Spotify lists album songs without a code. Asking for each one spends the app's shared
    // allowance and time, so in a list only a song that was not found by name is looked up.
    if (use !== 'list') await enrich();
    const key =
      (forRadio ? 'radio-match:v3:' : 'match:v4:') +
      JSON.stringify([song.id ?? song.isrc ?? '', song.artist, song.title, song.duration]);
    const score = (track: Track) =>
      scoreMatch(song, track) || (forRadio ? 0 : scoreRadioEdit(song, track));
    const cached = this.store.get<{ at: number; track: Track } | null>(key, null);
    if (cached && Date.now() - cached.at < 7 * 86400000) {
      const fresh = (await this.video([cached.track.id]))[0];
      if (fresh && score(fresh) >= 0.85 && (!forRadio || uploadMatchesCatalog(song, fresh)))
        return {
          ...fresh,
          catalog: matchedCatalog(song, fresh, cached.track),
          entryId: randomUUID(),
        };
    }
    const best = (tracks: Track[]) =>
      tracks
        .map((track) => ({ track, score: score(track), named: scoreMatch(song, track) > 0 }))
        .filter(
          (item) => item.score >= 0.85 && (!forRadio || uploadMatchesCatalog(song, item.track)),
        )
        .map((item) => ({ ...item, prefer: preferMatch(song, item.track) }))
        .sort(
          (a, b) =>
            a.prefer.ai - b.prefer.ai ||
            a.prefer.other - b.prefer.other ||
            Number(b.named) - Number(a.named) ||
            b.prefer.own - a.prefer.own ||
            a.prefer.extra - b.prefer.extra ||
            b.score - a.score,
        );
    let unverified = false;
    const onUnverified = () => {
      unverified = true;
    };
    // A playlist can hold hundreds of songs, far more than the result page should be asked for.
    const pageUse = forRadio ? 'radio' : use === 'link' ? 'search' : null;
    const byCode = async () =>
      song.isrc && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(song.isrc)
        ? best(await this.search(`"${song.isrc}"`, 6, true, undefined, onUnverified, pageUse))
        : [];
    let ranked = await byCode();
    if (!ranked.length) {
      const candidates = await this.search(
        `${song.artist} ${catalogTitle(song.title)} official audio`,
        12,
        true,
        undefined,
        onUnverified,
        pageUse,
      );
      ranked = best(candidates);
    }
    if (!ranked.length && (await enrich())) ranked = await byCode();
    if (!ranked[0]) {
      const message = `Could not find a reliable audio match for ${song.artist} - ${song.title}.`;
      // An upload that could not be checked may still be the right one later.
      throw unverified ? new UserError(message) : new NoMatchError(message);
    }
    const track = {
      ...ranked[0].track,
      catalog: matchedCatalog(song, ranked[0].track),
      entryId: randomUUID(),
    };
    this.store.cache(key, { at: Date.now(), track });
    return track;
  }
  // Catalog songs without an acceptable upload, cleared when it grows large.
  private readonly unplayableSongs = new Set<string>();
  // Performers whose searches gave no whole set, tried again after everybody else.
  private readonly barrenPerformers = new Set<string>();
  // Catalog songs whose last lookup failed, oldest failure first.
  private readonly deferredSongs = new Set<string>();
  rememberRadioTrack(track: Track) {
    const history = this.store.get<RadioTrack[]>('radio-history', []);
    this.store.set(
      'radio-history',
      [
        ...history.filter((item) => item.id !== track.id),
        { ...publicTrack(track)!, ...(track.catalog ? { catalog: track.catalog } : {}) },
      ].slice(-RADIO_HISTORY_LIMIT),
    );
  }
  radioHistory(): RadioTrack[] {
    const skipped = this.store.get<{ track: RadioTrack; at: number }[]>('radio-skipped-tracks', []);
    const recorded = this.store.history(RADIO_HISTORY_LIMIT).reverse();
    const canonical = this.store.get<RadioTrack[]>('radio-history', []);
    const identities = new Map(canonical.map((track) => [track.id, track]));
    const recordedIds = new Set(recorded.map((item) => item.video.id));
    return [
      ...canonical.filter((track) => !recordedIds.has(track.id)).map((track) => ({ track, at: 0 })),
      ...recorded.map((item) => ({
        track: identities.get(item.video.id) ?? item.video,
        at: item.at,
      })),
      ...skipped.filter((item) => Date.now() - item.at < 7 * 86400000),
    ]
      .sort((a, b) => a.at - b.at)
      .map((item) => item.track);
  }
  async radio(seed: Track, excluded: string[], current: RadioTrack[] = []) {
    if (seed.live || seed.music === false) return null;
    const recent = [...this.radioHistory(), ...current];
    const skipped = this.store.get<Record<string, number>>('radio-skips', {});
    const banned = [
      ...excluded,
      ...Object.entries(skipped)
        .filter(([, at]) => Date.now() - at < 7 * 86400000)
        .map(([id]) => id),
    ];
    const soundcloud = seed.source === 'soundcloud' && !seed.concert,
      audius = seed.source === 'audius' && !seed.concert;
    const result = await selectRadio({
      verifyContent: this.verifyRadioContent,
      seed,
      recent,
      excluded: banned,
      skipped: this.store
        .get<{ track: RadioTrack; at: number }[]>('radio-skipped-tracks', [])
        .filter((item) => Date.now() - item.at < 86400000)
        .map((item) => item.track),
      requireEmbeddable: Boolean(seed.concert),
      search: (query) =>
        soundcloud
          ? this.soundcloud(`sc:${query}`, 5, 5)
          : audius
            ? this.audius.search(query, 10)
            : this.search(query, 20, true),
      ...this.radioCatalog(),
      favoriteRecordings: this.store.favorites().flatMap((favorite) => {
        const recording = favoriteRecording(favorite.query);
        return recording ? [recording] : [];
      }),
      diagnose: (diagnostic) => console.info('core-radio', JSON.stringify(diagnostic)),
    });
    this.recommendationStatus =
      result.source === 'catalog' ||
      result.source === 'artist-catalog' ||
      result.source === 'concert'
        ? 'catalog'
        : result.source === 'mix'
          ? 'youtube'
          : soundcloud
            ? 'soundcloud'
            : audius
              ? 'audius'
              : 'artist';
    if (result.error) throw result.error;
    return result.track;
  }
  async spotify(kind: string, id: string): Promise<CatalogSong[]> {
    return this.spotifyCatalog.load(kind, id, this.store.settings().playlistLimit);
  }
}
function decode(value: string) {
  return value
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
