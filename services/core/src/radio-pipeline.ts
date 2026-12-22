import type { CatalogSong } from './matching.ts';
import { normalized, scoreMatch } from './matching.ts';
import { NoMatchError, type PublicTrack, type Track } from './types.ts';
import { metadataAiGenerated } from './music-content.ts';
import { verifyRadioContent, type RadioContentVerifier } from './youtube-content.ts';
import { isRadioSet } from './concert-radio.ts';
import { matchesStationRecording, radioStation, stationSong } from './radio-stations.ts';
import {
  copyRadioDescriptor,
  createRecommendationRanking,
  type FavoriteRecording,
} from './recommendation-ranking.ts';
import {
  createRadioRanker,
  leadArtist,
  isRadioMusic,
  isRadioTitle,
  radioArtist,
  radioGenre,
  radioDiscoveryGenre,
  radioQuery,
  radioRelated,
  radioSongMatcher,
  radioStyleCompatible,
  radioTitle,
  sameRadioRecording,
  specificRadioGenre,
  uploadMatchesCatalog,
} from './radio.ts';

export const RADIO_LIMITS = Object.freeze({
  contentChecks: 4,
  metadata: 12,
  descriptors: 50,
  similarMatches: 3,
  catalogMatches: 4,
  curatedMatches: 3,
  curatedResults: 12,
  searchResults: 20,
  discoverySearches: 2,
  candidates: 60,
  videoResults: 12,
  videoWaitMs: 4000,
  mixEnough: 4,
});
/** Optional song-relationship catalog (Deezer) and its playable matcher. */
export type RadioCatalog = Pick<
  RadioInput,
  | 'mix'
  | 'widerMix'
  | 'similar'
  | 'topTracks'
  | 'match'
  | 'concert'
  | 'unplayableSongs'
  | 'deferredSongs'
>;
export type RadioSource =
  'mix' | 'catalog' | 'artist-catalog' | 'curated' | 'genre' | 'artist' | 'concert';
type Stage = 'metadata' | 'mix' | 'catalog' | 'artist-catalog' | 'curated' | 'genre' | 'artist';
type StageResult = 'unavailable' | 'skipped' | 'selected' | 'empty' | 'filtered' | 'failed';
type Rejection =
  'content' | 'visibility' | 'style' | 'relationship' | 'excluded' | 'recording' | 'catalog-match';
export type RadioDiagnostic = {
  version: 2;
  outcome: 'selected' | 'empty' | 'filtered' | 'provider-error' | 'insufficient-metadata';
  seedGenre: string | null;
  artistKnown: boolean;
  metadata: 'unchanged' | 'refined' | 'unavailable';
  searches: number;
  failedSearches: number;
  contentChecks: number;
  contentUnavailable: number;
  musicVideo: StageResult;
  videoSearches: number;
  videoCandidates: number;
  candidates: number;
  catalogMatches: number;
  curatedSearches: number;
  failedCatalogMatches: number;
  source: RadioSource | null;
  stages: Record<Stage, StageResult>;
  rejected: Record<Rejection, number>;
};
export type RadioInput = {
  seed: Track;
  recent: PublicTrack[];
  excluded: string[];
  requireEmbeddable: boolean;
  search: (query: string) => Promise<Track[]>;
  /**
   * YouTube's own mix for the seed: uploads that are already playable, so no
   * search is needed. Only entries that pass `eligible` get their details loaded.
   */
  mix?: (seed: Track, eligible: (entry: Track) => boolean) => Promise<Track[]>;
  /** The mixes of the first songs in that mix: one hop, only when nothing else is left. */
  widerMix?: (seed: Track, eligible: (entry: Track) => boolean) => Promise<Track[]>;
  similar?: (seed: Track, alreadyKnown: (song: CatalogSong) => boolean) => Promise<CatalogSong[]>;
  topTracks?: (seed: Track) => Promise<CatalogSong[]>;
  /** Throws NoMatchError when no upload fits; any other error is a provider failure. */
  match?: (song: CatalogSong) => Promise<Track>;
  /** Follows a whole DJ set or festival show with a set by a related performer. */
  concert?: (seed: Track, recent: PublicTrack[], excluded: string[]) => Promise<Track | null>;
  favorites?: string[];
  /** Radio songs people skipped lately. They lower the artist, never block it. */
  skipped?: PublicTrack[];
  favoriteRecordings?: FavoriteRecording[];
  /** Catalog songs that found no acceptable upload; skipped so later picks try new songs. */
  unplayableSongs?: Set<string>;
  /** Songs whose last lookup failed; tried again, but after songs not yet attempted. */
  deferredSongs?: Set<string>;
  diagnose?: (diagnostic: RadioDiagnostic) => void;
  verifyContent?: RadioContentVerifier;
};
export type RadioSelection = {
  track: Track | null;
  source: RadioSource | null;
  diagnostic: RadioDiagnostic;
  error?: unknown;
};

// Channels that upload other artists' songs cannot name the recording's artist.
const uploaderOnly =
  /lyric|karaoke|cover|nightcore|remix|hits|records|nation|music|\btv\b|radio|\bncs\b|nocopyrightsounds|youtube|various artists|mrsuicidesheep|monstercat/i;

/**
 * A plain "Song" upload from a named channel has no artist in its title. Use the
 * channel only when the catalog recognizes it as this song's artist, so a fan or
 * label channel can never steer radio towards its other uploads.
 */
async function uploaderArtistSeed(
  seed: Track,
  similar: NonNullable<RadioInput['similar']>,
): Promise<Track | null> {
  const channel = seed.artist.replace(/\s*official$/i, '').trim();
  if (
    seed.source === 'soundcloud' ||
    !channel ||
    /\s[-–—|]\s|:\s/.test(seed.title) ||
    uploaderOnly.test(channel)
  )
    return null;
  const title = radioTitle(seed);
  if (!title) return null;
  const candidate = {
    ...seed,
    catalog: { title, artist: channel, duration: seed.duration },
  };
  try {
    return (await similar(candidate, () => false)).length ? candidate : null;
  } catch {
    return null;
  }
}

function emptyDiagnostic(seed: Track): RadioDiagnostic {
  return {
    version: 2,
    outcome: 'empty',
    seedGenre: radioGenre(seed),
    artistKnown: Boolean(radioArtist(seed)),
    musicVideo: 'skipped',
    videoSearches: 0,
    videoCandidates: 0,
    metadata: 'unchanged',
    searches: 0,
    failedSearches: 0,
    contentChecks: 0,
    contentUnavailable: 0,
    candidates: 0,
    catalogMatches: 0,
    curatedSearches: 0,
    failedCatalogMatches: 0,
    source: null,
    stages: {
      metadata: 'skipped',
      mix: 'unavailable',
      catalog: 'unavailable',
      'artist-catalog': 'unavailable',
      curated: 'unavailable',
      genre: 'skipped',
      artist: 'skipped',
    },
    rejected: {
      content: 0,
      visibility: 0,
      style: 0,
      relationship: 0,
      excluded: 0,
      recording: 0,
      'catalog-match': 0,
    },
  };
}

/** A set is followed by another whole set, never by a single song. */
async function selectSet(input: RadioInput): Promise<RadioSelection> {
  const diagnostic = emptyDiagnostic(input.seed);
  let track: Track | null = null,
    error: unknown;
  if (input.concert && !input.seed.aiGenerated && input.seed.music !== false)
    try {
      track = await input.concert(input.seed, input.recent, input.excluded);
    } catch (caught) {
      error = caught;
      diagnostic.outcome = 'provider-error';
    }
  diagnostic.source = track ? 'concert' : null;
  if (track) diagnostic.outcome = 'selected';
  input.diagnose?.(diagnostic);
  return {
    track,
    source: diagnostic.source,
    diagnostic,
    ...(error === undefined ? {} : { error }),
  };
}

const copyrightFree = (track: Track) =>
  /\b(?:ncs|nocopyrightsounds|(?:no|free)[\s-]copyright|copyright[\s-]free|royalty[\s-]free)\b/i.test(
    `${track.title} ${track.artist}`,
  );

/** Platform-neutral discovery and policy. No state writes, clocks or provider credentials. */
export async function selectRadio(input: RadioInput): Promise<RadioSelection> {
  if (isRadioSet(input.seed)) return selectSet(input);
  let original = input.seed;
  if (
    !radioArtist(original) &&
    !specificRadioGenre(original) &&
    input.similar &&
    !original.live &&
    original.music !== false &&
    original.aiGenerated !== true
  )
    original = (await uploaderArtistSeed(original, input.similar)) ?? original;
  let seed = original;
  const artist = radioArtist(original),
    station = radioStation(original);
  const diagnostic: RadioDiagnostic = {
    version: 2,
    outcome: 'empty',
    seedGenre: radioGenre(seed),
    artistKnown: Boolean(artist),
    musicVideo: 'skipped',
    videoSearches: 0,
    videoCandidates: 0,
    metadata: 'unchanged',
    searches: 0,
    failedSearches: 0,
    contentChecks: 0,
    contentUnavailable: 0,
    candidates: 0,
    catalogMatches: 0,
    curatedSearches: 0,
    failedCatalogMatches: 0,
    source: null,
    stages: {
      metadata: 'skipped',
      mix: input.mix ? 'skipped' : 'unavailable',
      catalog: input.similar && input.match ? 'skipped' : 'unavailable',
      'artist-catalog': input.topTracks && input.match ? 'skipped' : 'unavailable',
      curated: station ? 'skipped' : 'unavailable',
      genre: 'skipped',
      artist: 'skipped',
    },
    rejected: {
      content: 0,
      visibility: 0,
      style: 0,
      relationship: 0,
      excluded: 0,
      recording: 0,
      'catalog-match': 0,
    },
  };
  const finish = (
    track: Track | null,
    source: RadioSource | null,
    error?: unknown,
  ): RadioSelection => {
    diagnostic.source = source;
    if (track) diagnostic.outcome = 'selected';
    input.diagnose?.(diagnostic);
    return { track, source, diagnostic, ...(error === undefined ? {} : { error }) };
  };
  if (
    original.live ||
    original.music === false ||
    original.aiGenerated === true ||
    metadataAiGenerated(original.title, original.artist) === true ||
    (!artist &&
      !specificRadioGenre(seed) &&
      !(input.mix && (original.source ?? 'youtube') === 'youtube'))
  ) {
    diagnostic.outcome = 'insufficient-metadata';
    return finish(null, null);
  }

  // Learn only from a safe upload of the exact original recording. The original
  // object and catalog remain intact; later discovery still uses its identity.
  if (!specificRadioGenre(seed) && artist) {
    try {
      const candidates = (
        await input.search(`${artist} "${radioTitle(seed).replace(/"/g, '')}"`)
      ).slice(0, RADIO_LIMITS.metadata);
      const tagged = candidates.find(
        (track) =>
          isRadioMusic(track) &&
          track.embeddable &&
          specificRadioGenre(track) &&
          radioStyleCompatible(seed, track) &&
          sameRadioRecording(seed, track),
      );
      if (tagged) {
        seed = { ...original, title: tagged.title, genres: tagged.genres };
        diagnostic.metadata = 'refined';
        diagnostic.seedGenre = radioGenre(seed);
        diagnostic.stages.metadata = 'selected';
      } else diagnostic.stages.metadata = candidates.length ? 'filtered' : 'empty';
    } catch {
      diagnostic.metadata = 'unavailable';
      diagnostic.stages.metadata = 'failed';
    }
  }

  const ids = new Set([original.id, ...input.excluded, ...input.recent.map((track) => track.id)]);
  const ranker = createRadioRanker(seed, input.recent, input.excluded);
  const preferences = createRecommendationRanking(
    seed,
    input.recent,
    input.favorites,
    input.favoriteRecordings,
    input.skipped,
  );
  const known = [original, ...input.recent];
  const alreadyHeard = radioSongMatcher(known);
  const knownStationSongs = new Set(
    station?.songs.filter((song) => known.some((track) => matchesStationRecording(song, track))) ??
      [],
  );
  const repeatedStationSong = (track: Track) => {
    const song = station && stationSong(station, track);
    return song !== undefined && knownStationSongs.has(song);
  };
  const pool: {
    track: Track;
    source: RadioSource;
    related: boolean;
    themeMatch: boolean;
    index: number;
  }[] = [];
  let lastError: unknown;
  let successfulDiscovery = 0;
  const queries: { source: 'genre' | 'artist'; query: string }[] = [
    {
      source: radioDiscoveryGenre(seed) ? ('genre' as const) : ('artist' as const),
      query: radioQuery(seed),
    },
    ...(artist ? [{ source: 'artist' as const, query: `${artist} music audio` }] : []),
  ]
    .filter((query) => !station || query.source === 'genre')
    .filter(() => Boolean(artist || radioDiscoveryGenre(seed)))
    .slice(0, RADIO_LIMITS.discoverySearches);
  const reject = (reason: Rejection) => {
    diagnostic.rejected[reason]++;
    return false;
  };
  const admit = (value: Track, source: RadioSource, related = false) => {
    if (diagnostic.candidates >= RADIO_LIMITS.candidates) return false;
    diagnostic.candidates++;
    const track = { ...value };
    // Provider/search metadata is not a relationship token. Only this pass can
    // supply catalog proof after matching a named recording to the original seed.
    delete track.radioRelatedTo;
    if (!isRadioMusic(track) || track.concert) return reject('content');
    if (input.requireEmbeddable && ((track.source ?? 'youtube') !== 'youtube' || !track.embeddable))
      return reject('visibility');
    if (!radioStyleCompatible(seed, track)) return reject('style');
    // Copyright-free library music only follows a seed from that library.
    if (copyrightFree(track) && !copyrightFree(original)) return reject('style');
    // A genre search also finds songs merely named after the genre ("Hip Hop").
    if (
      source === 'genre' &&
      !related &&
      normalized(radioTitle(track)) === normalized(radioDiscoveryGenre(seed) ?? '')
    )
      return reject('relationship');
    const member = station ? stationSong(station, track) : undefined;
    if (member && knownStationSongs.has(member)) return reject('recording');
    // A recognized recording must not fall back to arbitrary videos by its artist.
    if (
      station &&
      !related &&
      !member &&
      !(specificRadioGenre(seed) && radioGenre(track) === specificRadioGenre(seed))
    )
      return reject('relationship');
    if (!radioRelated(seed, track, related || Boolean(member))) return reject('relationship');
    if (ids.has(track.id)) return reject('excluded');
    if (!ranker.rank([track], related || Boolean(member)).length) return reject('recording');
    pool.push({
      track,
      source,
      related: related || Boolean(member),
      themeMatch: Boolean(member),
      index: pool.length,
    });
    return true;
  };

  const descriptors = new Set<string>();
  const knownDescriptor = (song: CatalogSong) => {
    const recording: Track = {
      ...original,
      id: 'catalog',
      title: song.title,
      artist: `${song.artist} - Topic`,
      catalog: song,
    };
    return alreadyHeard(recording);
  };
  const discoverCatalog = async (source: 'catalog' | 'artist-catalog', limit: number) => {
    const discover = source === 'catalog' ? input.similar : input.topTracks;
    if (!discover || !input.match || !artist) return;
    let songs: CatalogSong[];
    try {
      songs = (await discover(original, knownDescriptor))
        .slice(0, RADIO_LIMITS.descriptors)
        .map(copyRadioDescriptor)
        .filter((song): song is CatalogSong => song !== null);
    } catch (error) {
      lastError = error;
      diagnostic.stages[source] = 'failed';
      return;
    }
    const localDescriptors = new Set<string>();
    const descriptorKey = (song: CatalogSong) =>
      JSON.stringify([normalized(song.artist), normalized(song.title)]);
    const eligible = songs.filter((song) => {
      if (
        !song ||
        typeof song.title !== 'string' ||
        typeof song.artist !== 'string' ||
        !song.title.trim() ||
        !song.artist.trim() ||
        !isRadioTitle(song.title)
      )
        return false;
      if (source === 'artist-catalog' && normalized(song.artist) !== normalized(artist))
        return false;
      const key = descriptorKey(song);
      if (descriptors.has(key) || localDescriptors.has(key) || input.unplayableSongs?.has(key))
        return false;
      if (knownDescriptor(song)) {
        reject('recording');
        return false;
      }
      localDescriptors.add(key);
      return true;
    });
    const before = pool.length;
    const attemptsBefore = diagnostic.catalogMatches,
      failuresBefore = diagnostic.failedCatalogMatches;
    const failedBefore = [...(input.deferredSongs ?? [])];
    const turn = (song: CatalogSong) => failedBefore.indexOf(descriptorKey(song));
    const ordered = preferences.descriptors(eligible).sort((a, b) => turn(a) - turn(b));
    for (const song of ordered) {
      if (
        diagnostic.catalogMatches >= limit ||
        diagnostic.catalogMatches >= RADIO_LIMITS.catalogMatches
      )
        break;
      diagnostic.catalogMatches++;
      descriptors.add(descriptorKey(song));
      try {
        const matched = await input.match(song);
        input.deferredSongs?.delete(descriptorKey(song));
        successfulDiscovery++;
        if (scoreMatch(song, matched) < 0.85 || !uploadMatchesCatalog(song, matched)) {
          reject('catalog-match');
          input.unplayableSongs?.add(descriptorKey(song));
          continue;
        }
        // Only a content rejection is the same for every seed. Style, visibility,
        // artist spacing and recent plays depend on the seed or the session.
        const lasting = () => diagnostic.rejected.content;
        const before = lasting();
        if (!admit(matched, source, source === 'catalog') && lasting() > before)
          input.unplayableSongs?.add(descriptorKey(song));
      } catch (error) {
        reject('catalog-match');
        // The provider answered: no upload fits. Retrying the same songs on every
        // pick would keep radio on the seed artist until nothing is left.
        if (error instanceof NoMatchError) {
          successfulDiscovery++;
          input.deferredSongs?.delete(descriptorKey(song));
          input.unplayableSongs?.add(descriptorKey(song));
          continue;
        }
        lastError = error;
        diagnostic.failedCatalogMatches++;
        // Move to the back of the line, so an outage cannot pin the same songs.
        input.deferredSongs?.delete(descriptorKey(song));
        input.deferredSongs?.add(descriptorKey(song));
      }
    }
    const attempts = diagnostic.catalogMatches - attemptsBefore;
    diagnostic.stages[source] =
      pool.length > before
        ? 'selected'
        : attempts > 0 && diagnostic.failedCatalogMatches - failuresBefore === attempts
          ? 'failed'
          : songs.length
            ? 'filtered'
            : 'empty';
  };
  // Rooms need embeddable videos and Discord does not, so their answers differ.
  const mixKey = (id: string) =>
    `mix:${input.requireEmbeddable ? 'embed:' : ''}${original.id}:${id}`;
  const discoverMix = async (load = input.mix) => {
    if (!load) return;
    const eligible = (entry: Track) =>
      isRadioMusic(entry) &&
      !ids.has(entry.id) &&
      !input.unplayableSongs?.has(mixKey(entry.id)) &&
      !alreadyHeard(entry);
    let found: Track[];
    try {
      found = await load(original, eligible);
    } catch (error) {
      lastError = error;
      diagnostic.stages.mix = 'failed';
      return;
    }
    if (found.length) successfulDiscovery++;
    const lasting = () =>
      diagnostic.rejected.content + diagnostic.rejected.style + diagnostic.rejected.visibility;
    for (const track of found) {
      const before = lasting();
      // These answers stay the same for this seed, so later picks look further.
      if (!admit(track, 'mix', true) && lasting() > before)
        input.unplayableSongs?.add(mixKey(track.id));
    }
    diagnostic.stages.mix = pool.length ? 'selected' : found.length ? 'filtered' : 'empty';
  };
  // A themed station keeps its own vetted songs.
  if (!station) await discoverMix();
  const enough = pool.length >= RADIO_LIMITS.mixEnough;
  if (!enough) await discoverCatalog('catalog', RADIO_LIMITS.similarMatches);
  if (station) {
    const before = pool.length;
    let attempts = 0,
      failures = 0,
      foundAny = false;
    const eligible = station.songs.filter(
      (song) =>
        !known.some((track) => matchesStationRecording(song, track)) && !knownDescriptor(song),
    );
    for (const song of preferences.descriptors(eligible)) {
      if (
        attempts >= RADIO_LIMITS.curatedMatches ||
        diagnostic.catalogMatches >= RADIO_LIMITS.catalogMatches
      )
        break;
      attempts++;
      diagnostic.catalogMatches++;
      diagnostic.curatedSearches++;
      descriptors.add(JSON.stringify([normalized(song.artist), normalized(song.title)]));
      try {
        const found = (
          await input.search(`${song.artist} "${song.title.replace(/"/g, '')}" official audio`)
        ).slice(0, RADIO_LIMITS.curatedResults);
        successfulDiscovery++;
        foundAny ||= found.length > 0;
        for (const candidate of found) {
          if (!isRadioMusic(candidate)) {
            reject('content');
            continue;
          }
          if (!matchesStationRecording(song, candidate)) {
            reject('catalog-match');
            continue;
          }
          if (admit(candidate, 'curated', true)) break;
        }
      } catch (error) {
        lastError = error;
        failures++;
        diagnostic.failedCatalogMatches++;
      }
    }
    diagnostic.stages.curated =
      pool.length > before
        ? 'selected'
        : failures === attempts && attempts > 0
          ? 'failed'
          : foundAny
            ? 'filtered'
            : 'empty';
  }
  if (!pool.length) await discoverCatalog('artist-catalog', RADIO_LIMITS.catalogMatches);

  // Both bounded discovery pools participate. An early same-artist catalog or
  // genre hit cannot hide a later, equally supported and more diverse song.
  const stagePriority: Record<StageResult, number> = {
    unavailable: 0,
    skipped: 0,
    failed: 1,
    empty: 2,
    filtered: 3,
    selected: 4,
  };
  const discoveries = await Promise.all(
    (enough ? [] : queries).map(async ({ source, query }) => {
      diagnostic.searches++;
      try {
        return { source, found: (await input.search(query)).slice(0, RADIO_LIMITS.searchResults) };
      } catch (error) {
        return { source, error };
      }
    }),
  );
  // Fetch only the two existing bounded pools concurrently. Admit their results
  // in query order, so provider completion timing cannot change tie-breaking.
  // Core coalesces overlapping cold video IDs before hydration.
  for (const discovery of discoveries) {
    const { source, found } = discovery;
    let status: StageResult;
    if (found) {
      successfulDiscovery++;
      const before = pool.length;
      for (const candidate of found) admit(candidate, source);
      status = pool.length > before ? 'selected' : found.length ? 'filtered' : 'empty';
    } else {
      lastError = discovery.error;
      diagnostic.failedSearches++;
      status = 'failed';
    }
    if (stagePriority[status] > stagePriority[diagnostic.stages[source]])
      diagnostic.stages[source] = status;
  }

  const previous = input.recent.at(-1);
  const sameArtist = (track: Track) =>
    previous && leadArtist(radioArtist(track)) === leadArtist(radioArtist(previous));
  if (!station && input.widerMix && pool.every((item) => sameArtist(item.track)))
    await discoverMix(input.widerMix);
  // An upload whose AI check gave no answer waits behind the ones not yet asked about.
  const checkKey = (track: Track) => 'check:' + track.id;
  const uncertain = (item: (typeof pool)[number]) =>
    Number(input.deferredSongs?.has(checkKey(item.track)) ?? false);
  pool.sort((a, b) => uncertain(a) - uncertain(b) || preferences.compare(a, b));
  const checks = new Map<string, boolean>();
  const contentAllowed = async (track: Track) => {
    const key = `${track.source ?? 'youtube'}:${track.id}`;
    if (checks.has(key)) return checks.get(key)!;
    if (diagnostic.contentChecks >= RADIO_LIMITS.contentChecks) return false;
    diagnostic.contentChecks++;
    let disclosure: Awaited<ReturnType<RadioContentVerifier>> = 'unknown';
    try {
      disclosure = await (input.verifyContent ?? verifyRadioContent)(track);
    } catch {
      /* unavailable is not approval */
    }
    const allowed = disclosure === 'not-observed';
    input.deferredSongs?.delete(checkKey(track));
    if (!allowed) {
      reject('content');
      if (disclosure === 'unknown') {
        diagnostic.contentUnavailable++;
        input.deferredSongs?.add(checkKey(track));
      } else input.unplayableSongs?.add(mixKey(track.id));
    }
    checks.set(key, allowed);
    return allowed;
  };
  let chosen: (typeof pool)[number] | undefined;
  for (const candidate of pool) {
    if (await contentAllowed(candidate.track)) {
      chosen = candidate;
      break;
    }
    if (diagnostic.contentChecks >= RADIO_LIMITS.contentChecks) break;
  }
  if (chosen) {
    // Format preference is scoped to the already selected recording. A video
    // must never buy a different song a better genre/diversity/favorite rank.
    const selected = chosen.track;
    const artist = radioArtist(selected);
    const title = radioTitle(selected)
      .replace(/\s+official(?: music)? (?:audio|video)\s*$/i, '')
      .trim();
    const musicVideo = (track: Track) =>
      (track.source ?? 'youtube') === 'youtube' &&
      /\bofficial(?: music)? video\b/i.test(track.title) &&
      !/\b(?:official audio|lyric(?:s)? video|visualizer)\b/i.test(track.title);
    const eligibleVideo = (value: Track) => {
      if (!artist || (selected.source ?? 'youtube') !== 'youtube') return null;
      const raw = { ...value };
      // A title is a format hint, not proof of authenticity. Catalog labels
      // supplied with a search result cannot establish its recording identity.
      delete raw.catalog;
      delete raw.radioRelatedTo;
      if (
        !musicVideo(raw) ||
        !isRadioMusic(raw) ||
        raw.concert ||
        repeatedStationSong(raw) ||
        (input.requireEmbeddable && !raw.embeddable) ||
        ids.has(raw.id) ||
        !sameRadioRecording(selected, raw) ||
        !radioStyleCompatible(selected, raw) ||
        !radioStyleCompatible(seed, raw) ||
        !ranker.rank([raw], chosen.related).length
      )
        return null;
      return raw;
    };
    let video = pool.map((item) => eligibleVideo(item.track)).find((track) => track !== null);
    if (!video && (selected.source ?? 'youtube') === 'youtube' && artist) {
      diagnostic.videoSearches++;
      try {
        // A song is already chosen. Silence is worse than audio without its video.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tooLate = new Promise<never>((_, giveUp) => {
          timer = setTimeout(() => giveUp(new Error('late')), RADIO_LIMITS.videoWaitMs);
        });
        const found = (
          await Promise.race([
            input.search(`${artist} "${title.replace(/"/g, '')}" official music video`),
            tooLate,
          ]).finally(() => clearTimeout(timer))
        ).slice(0, RADIO_LIMITS.videoResults);
        diagnostic.videoCandidates = found.length;
        video = found.map(eligibleVideo).find((track) => track !== null);
        diagnostic.musicVideo = video ? 'selected' : found.length ? 'filtered' : 'empty';
      } catch {
        // An optional format lookup cannot invalidate an eligible audio match.
        diagnostic.musicVideo = 'failed';
      }
    } else if (video) diagnostic.musicVideo = 'selected';
    // A preferred video is another upload and needs its own disclosure check.
    if (video && !(await contentAllowed(video))) {
      video = undefined;
      diagnostic.musicVideo = 'filtered';
    }
    return finish({ ...(video ?? selected), radioRelatedTo: original.id }, chosen.source);
  }
  if (!artist && !specificRadioGenre(seed)) {
    diagnostic.outcome = 'insufficient-metadata';
    return finish(null, null);
  }
  diagnostic.outcome =
    !successfulDiscovery && lastError
      ? 'provider-error'
      : diagnostic.candidates ||
          diagnostic.rejected['catalog-match'] > diagnostic.failedCatalogMatches
        ? 'filtered'
        : 'empty';
  return finish(null, null, diagnostic.outcome === 'provider-error' ? lastError : undefined);
}
