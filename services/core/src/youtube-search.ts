import { readYouTubePage, YouTubePageRefused } from './youtube-page.ts';

export type SearchEntry = {
  id: string;
  title: string;
  artist: string;
  duration: number;
  live: boolean;
};
type Renderer = Record<string, unknown>;
const REQUEST_MS = 5000;
const REMEMBER_MS = 300000;
const MAX_REMEMBERED = 50;
const MAX_PENDING = 8;
/** YouTube asked for fewer requests. Playback uses the same address, so do not insist. */
const REFUSED_MS = 600000;
const FAILED_MS = 30000;

const field = (value: unknown, ...keys: string[]): unknown => {
  for (const key of keys)
    value = value !== null && typeof value === 'object' ? (value as Renderer)[key] : undefined;
  return value;
};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) =>
  list(field(value, 'runs'))
    .map((run) => String(field(run, 'text') ?? ''))
    .join('')
    .trim();

/** The ordinary results in page order. A changed page gives none, and the caller asks elsewhere. */
export function youtubeSearchEntries(html: string): SearchEntry[] {
  const marker = /ytInitialData\s*=\s*\{/.exec(html);
  if (!marker) return [];
  const start = marker.index + marker[0].length - 1,
    end = html.indexOf(';</script>', start);
  let data: unknown;
  try {
    data = JSON.parse(html.slice(start, end));
  } catch {
    return [];
  }
  const found = new Map<string, SearchEntry>();
  const sections = field(
    data,
    'contents',
    'twoColumnSearchResultsRenderer',
    'primaryContents',
    'sectionListRenderer',
    'contents',
  );
  // Adverts and shelves such as "People also watched" use other renderers beside these.
  for (const section of list(sections))
    for (const item of list(field(section, 'itemSectionRenderer', 'contents'))) {
      const video = field(item, 'videoRenderer'),
        id = field(video, 'videoId'),
        title = text(field(video, 'title'));
      if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id) || !title || found.has(id)) continue;
      const length = String(field(video, 'lengthText', 'simpleText') ?? ''),
        live = list(field(video, 'thumbnailOverlays')).some(
          (overlay) => field(overlay, 'thumbnailOverlayTimeStatusRenderer', 'style') === 'LIVE',
        );
      // Without a length it is a live stream or a premiere that has not started.
      if (!live && !/^\d+(?::\d\d){1,2}$/.test(length)) continue;
      found.set(id, {
        id,
        title,
        artist: text(field(video, 'ownerText')) || 'YouTube',
        duration: live
          ? 0
          : length.split(':').reduce((total, part) => total * 60 + Number(part), 0),
        live,
      });
    }
  return [...found.values()];
}

/**
 * Finds videos on YouTube's public result page. The Data API allows only 100 searches a day,
 * and starting the extractor for each search takes seconds.
 */
export class YouTubeSearch {
  private remembered = new Map<string, { at: number; entries: SearchEntry[] }>();
  private pending = new Map<string, Promise<SearchEntry[]>>();
  private pausedUntil = 0;
  private request: typeof fetch;
  private now: () => number;
  constructor(request: typeof fetch = (...args) => fetch(...args), now = Date.now) {
    this.request = request;
    this.now = now;
  }
  /** Rejects when the page is unavailable. */
  async find(query: string): Promise<SearchEntry[]> {
    const key = query.trim().normalize('NFKC').toLowerCase(),
      known = this.remembered.get(key);
    if (known && this.now() - known.at < REMEMBER_MS) return known.entries;
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.now() < this.pausedUntil || this.pending.size >= MAX_PENDING)
      throw new Error('The YouTube result page is unavailable.');
    const work = this.read(key).finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }
  private async read(key: string) {
    try {
      // The filter shows videos only, without channels and playlists.
      const path = '/results?hl=en&sp=EgIQAQ%3D%3D&search_query=' + encodeURIComponent(key),
        html = await readYouTubePage(this.request, path, AbortSignal.timeout(REQUEST_MS), 'manual'),
        entries = youtubeSearchEntries(html);
      if (entries.length) {
        this.remembered.delete(key);
        if (this.remembered.size >= MAX_REMEMBERED)
          this.remembered.delete(this.remembered.keys().next().value!);
        this.remembered.set(key, { at: this.now(), entries });
      }
      return entries;
    } catch (error) {
      this.pausedUntil =
        this.now() + (error instanceof YouTubePageRefused ? REFUSED_MS : FAILED_MS);
      throw error;
    }
  }
}
export const youtubeSearch = new YouTubeSearch();
