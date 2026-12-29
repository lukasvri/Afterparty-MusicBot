<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import { ROOM_QUEUE_LIMIT } from '../../../../../services/core/src/protocol.ts';
  import {
    CONCERT_CATALOG,
    CONCERT_SOURCES,
    CONCERT_PLAYLISTS,
  } from '../../../../../lib/concert-catalog.ts';
  import { concertSets, findSets, titleDetail } from '#lib/library/concert-search.ts';
  let {
    busy,
    capacity = ROOM_QUEUE_LIMIT,
    queuedIds = [],
    onAdd,
    onPreviewPlaylist,
  }: {
    busy: boolean;
    capacity?: number;
    queuedIds?: readonly string[];
    onAdd: (ids: readonly string[]) => Promise<void> | void;
    onPreviewPlaylist?: (url: string) => void;
  } = $props();
  const limit = $derived(
    Math.max(0, Math.min(ROOM_QUEUE_LIMIT, Number.isFinite(capacity) ? Math.floor(capacity) : 0)),
  );
  const events = [...new Map(CONCERT_CATALOG.map((entry) => [entry.eventId, entry.eventName]))];
  // An empty festival and year zero mean all of them.
  let eventId = $state('');
  let year = $state(0);
  let adding = $state(false);
  let error = $state('');
  let query = $state('');
  let page = $state(0);
  const yearsOf = (event: string) => [...new Set(concertSets(event).map((entry) => entry.year))];
  const years = $derived(yearsOf(eventId));
  const selected = $derived(concertSets(eventId, year));
  const scope = $derived(
    [events.find(([value]) => value === eventId)?.[1], year || ''].filter(Boolean).join(' '),
  );
  const coverage = $derived(
    CONCERT_SOURCES.find((source) => source.eventId === eventId && source.year === year),
  );
  const playlist = $derived(
    CONCERT_PLAYLISTS.find((source) => source.eventId === eventId && source.year === year),
  );
  const found = $derived(findSets(selected, query));
  const filtered = $derived(found.sets);
  const instead = $derived(
    (found.corrected ?? found.others)?.replace(/(?:^| )\p{L}/gu, (start) => start.toUpperCase()),
  );
  const count = $derived(filtered.length === 1 ? 'set' : 'sets');
  const summary = $derived(
    found.corrected
      ? `Nothing matches “${query.trim()}”. Showing ${filtered.length} ${count} for`
      : found.others
        ? `No set matches all of “${query.trim()}”. Showing ${filtered.length} other ${count} by`
        : `${filtered.length} matching ${count}`,
  );
  const pages = $derived(Math.max(1, Math.ceil(filtered.length / 20)));
  const currentPage = $derived(Math.min(page, pages - 1));
  const shown = $derived(filtered.slice(currentPage * 20, (currentPage + 1) * 20));
  const pendingSets = $derived(selected.filter((entry) => !queuedIds.includes(entry.videoId)));
  function reset() {
    page = 0;
    error = '';
  }
  async function add(ids: readonly string[]) {
    if (busy || adding || !ids.length) return;
    const next = ids.filter((id) => !queuedIds.includes(id));
    if (!next.length) return;
    if (next.length > limit) {
      error = `The queue has room for ${limit} more sets. Add a single set or make room first.`;
      return;
    }
    error = '';
    adding = true;
    try {
      await onAdd(next);
    } catch (caught) {
      error =
        caught instanceof Error
          ? caught.message
          : 'These sets could not be added. Check the queue before retrying.';
    } finally {
      adding = false;
    }
  }
</script>

<section class="catalog" aria-labelledby="festival-title" aria-busy={adding}>
  <h2 id="festival-title" tabindex="-1">Festival concerts</h2>
  {#if events.length}
    <p>Full sets from official uploads. Search them all, or pick a festival and a year.</p>
    <label class="sr-only" for="festival-search">Find an artist or stage</label>
    <div class="search">
      <Icon name="search" />
      <input
        id="festival-search"
        type="search"
        bind:value={query}
        maxlength="120"
        autocomplete="off"
        oninput={() => {
          page = 0;
        }}
        placeholder="Artist, stage or year"
      />
    </div>
    <div class="filters">
      <div class="field">
        <label for="festival-event">Festival</label><select
          id="festival-event"
          value={eventId}
          onchange={(event) => {
            eventId = event.currentTarget.value;
            // A search goes on through every year. Without one, the newest year comes first.
            year = eventId && !query.trim() ? (yearsOf(eventId)[0] ?? 0) : 0;
            reset();
          }}
        >
          <option value="">All festivals</option>
          {#each events as [value, name] (value)}<option {value}>{name}</option>{/each}
        </select>
      </div>
      <div class="field">
        <label for="festival-year">Year</label><select
          id="festival-year"
          value={year}
          onchange={(event) => {
            year = Number(event.currentTarget.value);
            reset();
          }}
        >
          <option value={0}>All years</option>
          {#each years as value (value)}<option {value}>{value}</option>{/each}
        </select>
      </div>
    </div>
    <div class="year-summary">
      {#if query.trim()}<p role="status">
          {summary}{#if instead}{' '}<strong>{instead}</strong>{/if}{scope ? ` in ${scope}` : ''}
        </p>{:else}<p role="status" aria-live="polite" aria-atomic="true">
          {selected.length} festival sets{year ? ` from ${year}` : ''}
        </p>{/if}
      {#if eventId && year && !query.trim()}<button
          type="button"
          disabled={busy || adding || !pendingSets.length || pendingSets.length > limit}
          onclick={() => {
            void add(selected.map((entry) => entry.videoId));
          }}
        >
          Add selected year to queue
        </button>{/if}
    </div>
    {#if eventId && year && !query.trim() && pendingSets.length > limit}
      <p class="note" role="status">
        The selected year has {pendingSets.length} new sets, but the queue has room for {limit}. Add
        individual sets or make room first.
      </p>
      {#if limit > 0}<button
          type="button"
          disabled={busy || adding}
          onclick={() => {
            void add(pendingSets.slice(0, limit).map((entry) => entry.videoId));
          }}
        >
          Add next {limit}
          {limit === 1 ? 'set' : 'sets'} from {year}
        </button>{/if}
    {/if}
    {#if error}<p role="alert" class="error">{error}</p>{/if}
    <ol aria-labelledby="festival-title" start={currentPage * 20 + 1}>
      {#each shown.map( (set) => ({ ...set, queued: queuedIds.includes(set.videoId), detail: titleDetail(set) }) ) as entry (entry.id)}
        <li>
          <a
            class="cover"
            href={`https://www.youtube.com/watch?v=${entry.videoId}`}
            target="_blank"
            rel="noopener noreferrer"
            title={entry.uploaderName
              ? `Official upload by ${entry.uploaderName}`
              : `Linked by ${entry.sourcePublisher}`}
            aria-label="Official video ↗"
            aria-describedby={`festival-set-${entry.videoId}`}
          >
            <TrackThumbnail image={`https://i.ytimg.com/vi/${entry.videoId}/mqdefault.jpg`} />
            <span class="open"><Icon name="external" size={13} /></span>
          </a>
          <div class="set">
            <h3 id={`festival-set-${entry.videoId}`}>{entry.artist}</h3>
            <p class="source">
              {[eventId && year ? '' : `${entry.eventName} ${entry.year}`, entry.stage]
                .filter(Boolean)
                .join(' · ') || entry.eventName}
            </p>
            {#if entry.detail}<p class="title">{entry.detail}</p>{/if}
          </div>
          <button
            type="button"
            class={{ add: true, queued: entry.queued }}
            disabled={busy || adding || !limit || entry.queued}
            title={entry.queued ? 'Already queued' : 'Add set to queue'}
            aria-label={`Add festival set: ${entry.title}`}
            onclick={() => {
              void add([entry.videoId]);
            }}
          >
            <Icon name={entry.queued ? 'check' : 'add'} />
          </button>
        </li>{/each}
    </ol>
    {#if !filtered.length}<p role="status">
        No sets match this search. Try another artist{scope ? `, or search all festivals` : ''}.
      </p>{/if}
    {#if pages > 1}<nav class="actions" aria-label="Festival pages">
        <button
          type="button"
          disabled={currentPage === 0}
          onclick={() => {
            page = currentPage - 1;
          }}
        >
          Previous sets
        </button>
        <span>Page {currentPage + 1} of {pages}</span>
        <button
          type="button"
          disabled={currentPage >= pages - 1}
          onclick={() => {
            page = currentPage + 1;
          }}
        >
          Next sets
        </button>
      </nav>{/if}
    {#if coverage}<p class="coverage">
        Includes all {coverage.videoIds.length} verified matching-year links in
        {coverage.publisherName}'s checked source snapshot. Checked {coverage.checkedAt}.{' '}
        <a
          href={coverage.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Festival source ↗"
        >
          Festival source <Icon name="external" size={15} />
        </a>{' '}
        {#if coverage.excluded.length}
          {coverage.excluded.length} source {coverage.excluded.length === 1
            ? 'link was'
            : 'links were'}
          omitted: {[...new Set(coverage.excluded.map((entry) => entry.reason))].join(' ')}{/if}
        {#if coverage.duplicateCount}
          {coverage.duplicateCount} repeated source entries are listed once.
        {/if}
      </p>{:else}<p class="coverage">
        A curated selection of official uploads. The complete source archive has not been verified.
      </p>{/if}
    {#if playlist}<div class="source-playlist">
        <p>
          {playlist.label}. Preview the source's available entries before choosing sets to add.
          Loading keeps the current queue unchanged.
        </p>
        <div class="actions">
          {#if onPreviewPlaylist}<button
              type="button"
              disabled={busy || adding}
              onclick={() => onPreviewPlaylist?.(playlist.url)}
            >
              Preview source playlist
            </button>{/if}
          <a
            href={playlist.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open source playlist ↗"
          >
            Open source playlist <Icon name="external" size={15} />
          </a>
        </div>
      </div>{/if}
  {:else}<p role="status">No festival sets are listed yet.</p>{/if}
  <p class="note">
    Video availability and browser playback depend on the uploader. Adding sets keeps your current
    playback and saved evenings.
  </p>
</section>

<style>
  .catalog {
    padding: 22px 20px;
    min-width: 0;
  }
  h2 {
    font-size: var(--panel-title);
    letter-spacing: -0.045em;
    line-height: 1.2;
    margin: 10px 0;
    scroll-margin-top: 82px;
  }
  p {
    font-size: 14px;
    color: var(--muted);
    line-height: 1.6;
    margin: 12px 0;
    max-width: 78ch;
  }
  .search {
    position: relative;
    margin: 18px 0 14px;
  }
  .search > :global(svg) {
    position: absolute;
    left: 14px;
    top: 14px;
    color: var(--muted);
    pointer-events: none;
  }
  .search input {
    padding-left: 44px;
  }
  .filters {
    display: grid;
    grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
    gap: 12px;
  }
  .field {
    min-width: 0;
  }
  .field label {
    display: block;
    color: var(--muted);
    font-size: 12px;
    font-weight: 550;
    margin-bottom: 6px;
  }
  select,
  input[type='search'] {
    font: inherit;
    font-size: 16px;
    color: inherit;
    background: var(--field);
    border: 1px solid var(--line-strong);
    min-height: 48px;
    padding-block: 11px;
    padding-right: 14px;
    border-radius: var(--control-radius);
    width: 100%;
  }
  select {
    padding-left: 12px;
  }
  select:focus-visible,
  input[type='search']:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: 2px;
  }
  button {
    background: var(--surface-raised);
    color: inherit;
    border: 1px solid var(--line-strong);
    border-radius: var(--control-radius);
    padding: 11px 15px;
    min-height: 44px;
    font-size: 13px;
    font-weight: 550;
    line-height: 1.4;
  }
  button:hover:not(:disabled) {
    background: var(--surface-hover);
    border-color: var(--line-strong);
  }
  .year-summary,
  .actions {
    display: flex;
    gap: 8px 12px;
    align-items: center;
    flex-wrap: wrap;
  }
  .year-summary {
    justify-content: space-between;
    min-height: 44px;
    margin: 16px 0 8px;
  }
  .year-summary p {
    color: var(--text-soft);
    font-weight: 550;
    margin: 0;
    overflow-wrap: anywhere;
  }
  .year-summary strong {
    color: var(--text);
  }
  ol {
    list-style: none;
    padding: 0;
    margin: 8px 0 14px;
  }
  li {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 0;
    border-top: 1px solid var(--line);
    min-width: 0;
  }
  .cover {
    position: relative;
    flex: 0 0 auto;
    border-radius: var(--radius-small);
  }
  .cover :global(.track-thumbnail) {
    width: 112px;
  }
  .cover:hover :global(.track-thumbnail) {
    border-color: var(--red);
  }
  .open {
    position: absolute;
    right: 5px;
    bottom: 5px;
    display: grid;
    padding: 4px;
    border-radius: var(--radius-small);
    background: rgb(0 0 0 / 72%);
    color: var(--text);
  }
  .set {
    flex: 1;
    min-width: 0;
  }
  h3 {
    font-size: 15px;
    line-height: 1.3;
    letter-spacing: -0.015em;
    overflow-wrap: anywhere;
  }
  .set p {
    font-size: 12px;
    line-height: 1.45;
    margin: 3px 0 0;
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }
  .set .source {
    color: var(--text-soft);
  }
  .add {
    flex: 0 0 44px;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    padding: 0;
    border-radius: var(--control-radius);
  }
  .add:hover:not(:disabled) {
    background: var(--red);
    border-color: var(--red);
    color: var(--on-red);
  }
  .queued {
    color: var(--online);
  }
  .actions a,
  .coverage a {
    color: var(--text-soft);
    text-decoration: underline;
    text-underline-offset: 4px;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
  }
  .coverage,
  .note {
    font-size: 12px;
  }
  .source-playlist {
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .source-playlist p {
    font-size: 12px;
  }
  nav.actions {
    justify-content: space-between;
    padding: 12px 0;
    border-top: 1px solid var(--line);
    font-size: 13px;
    color: var(--muted);
  }
  .error {
    color: var(--red-bright);
    padding: 12px 16px;
    background: var(--tint);
    border: 1px solid var(--tint-line);
    border-radius: var(--control-radius);
  }
  @media (max-width: 480px) {
    .catalog {
      padding: 22px 16px;
    }
    li {
      gap: 10px;
    }
    .cover :global(.track-thumbnail) {
      width: 96px;
    }
  }
</style>
