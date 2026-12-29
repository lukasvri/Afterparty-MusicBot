<script module lang="ts">
  /** For Back: how much of a list was drawn when somebody left it, and what was pressed there. */
  const leftAt = new Map<string, { limit: number; from: string }>();
</script>

<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import PageToolbar from '#lib/ui/PageToolbar.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import SetCard from './SetCard.svelte';
  import { normalized } from '../../../../../services/core/src/matching.ts';
  import { FEATURED_SETS, type FestivalSet } from './set-search.ts';
  import { EVERY_SET, sameChoice, setsLink, type SetChoice } from './set-address.ts';
  import {
    FESTIVALS,
    artistName,
    artistsIn,
    concertSets,
    featuredSets,
    findSets,
    highlights,
    setById,
    setsBy,
    yearsOf,
  } from './set-index.ts';
  let {
    choice,
    room,
    busy,
    capacity = 0,
    queuedIds = [],
    pendingIds = [],
    returned = 0,
    onChoose,
    onTitle,
    onPlay,
  }: {
    choice: SetChoice;
    /** The room that plays on beneath, which gets the sets in its queue. */
    room?: string;
    busy: boolean;
    capacity?: number;
    queuedIds?: readonly string[];
    /** Sent by guests, and waiting for the host's yes. */
    pendingIds?: readonly string[];
    /** Counts the steps Back and Forward. Zero when the list was opened in another way. */
    returned?: number;
    /** Typing changes the address in place, and a wider choice goes back to it. */
    onChoose: (choice: SetChoice, how: 'open' | 'close' | 'typing') => void;
    /** What is shown, for the title of the page. Empty when that is everything. */
    onTitle: (title: string) => void;
    onPlay: (set: FestivalSet) => Promise<void>;
  } = $props();

  const everything = concertSets();
  const total = everything.length.toLocaleString('en');
  /** Enough to fill a screen. More follow while somebody scrolls. */
  const CHUNK = 60;

  let place = $state<'room' | 'discord'>('room');
  let playing = $state('');
  let copied = $state('');
  let message = $state('');
  let failed = $state('');
  /** The set that `failed` is about, or nothing for a whole list. */
  let failedAt = '';
  let turn = $state(Math.floor(Date.now() / 86_400_000));
  let limit = $state(CHUNK);
  let width = $state(0);
  let resultHeading = $state<HTMLElement>();
  let knownHeading = $state<HTMLElement>();
  let search = $state<HTMLInputElement>();

  const festival = $derived(FESTIVALS.find(({ id }) => id === choice.festival));
  const allYears = yearsOf(everything);
  const years = $derived(festival?.years ?? allYears);
  const year = $derived(years.includes(choice.year) ? choice.year : 0);
  const inScope = $derived(concertSets(festival?.id, year));
  const artist = $derived(artistName(choice.artist));
  const found = $derived(
    artist ? { sets: setsBy(inScope, choice.artist) } : findSets(inScope, choice.query),
  );
  const query = $derived(artist ? '' : choice.query.trim());
  const browsing = $derived(!festival && !year && !artist && !query && !choice.artists);
  const scope = $derived([festival?.name, year || ''].filter(Boolean).join(' '));
  const instead = $derived(
    ('corrected' in found && found.corrected) || ('others' in found && found.others) || '',
  );
  const capital = (words: string) =>
    words.replace(/(?:^| )\p{L}/gu, (start) => start.toUpperCase());
  const shared = $derived(choice.set ? setById(choice.set) : undefined);
  const title = $derived(
    choice.artists
      ? `Artists${scope ? ` at ${scope}` : ''}`
      : artist
        ? artist
        : query
          ? `“${capital(instead || query)}”`
          : scope || 'All sets',
  );
  $effect(() =>
    onTitle(
      shared
        ? `${shared.artist} at ${shared.eventName} ${shared.year}`
        : browsing
          ? ''
          : artist && scope
            ? `${artist} at ${scope}`
            : title,
    ),
  );
  const count = $derived(
    `${found.sets.length.toLocaleString('en')} ${found.sets.length === 1 ? 'set' : 'sets'}`,
  );
  const summary = $derived(
    choice.artists
      ? ''
      : !query
        ? `${count}${artist && scope ? ` at ${scope}` : ''}`
        : 'corrected' in found && found.corrected
          ? `Nothing matches “${query}”. ${count} for the closest name${scope ? ` in ${scope}` : ''}`
          : 'others' in found && found.others
            ? `No set matches all of “${query}”. ${count} by this artist elsewhere`
            : `${count}${scope ? ` in ${scope}` : ''}`,
  );
  const shown = $derived(found.sets.slice(0, limit));
  /** Without a year or a search, every year has its own heading. */
  const byYear = $derived(!year && !query && yearsOf(found.sets).length > 1);
  const groups = $derived(
    !byYear
      ? [{ year: 0, sets: shown }]
      : yearsOf(shown).map((value) => ({
          year: value,
          sets: shown.filter((set) => set.year === value),
        })),
  );
  const artists = $derived(choice.artists ? artistsIn(inScope) : []);
  const letters = $derived.by(() => {
    const byLetter = new Map<string, typeof artists>();
    for (const entry of artists) {
      const first = entry.key[0]!.toUpperCase(),
        letter = /[A-Z]/.test(first) ? first : '#';
      byLetter.set(letter, [...(byLetter.get(letter) ?? []), entry]);
    }
    return [...byLetter];
  });
  // One row of covers that fits exactly. A phone swipes through more of them.
  const columns = $derived(
    width > 760
      ? Math.min(FEATURED_SETS, Math.floor((width + 18) / (Math.max(212, width / 9) + 18)))
      : FEATURED_SETS,
  );
  const inQueue = $derived(new Set(queuedIds));
  const pending = $derived(new Set(pendingIds));
  const full = $derived(Boolean(room) && capacity < 1);
  const action = $derived(place === 'room' && room ? 'Add' : 'Play');
  const discordLink = (set: FestivalSet) => `/discord?set=${set.videoId}`;

  const address = () => setsLink(location.origin, choice);
  function choose(
    change: Partial<SetChoice>,
    how: 'open' | 'close' | 'typing' = 'open',
    from?: string,
  ) {
    const next = { ...choice, ...change };
    if (from) leaveFrom(from);
    else leftAt.delete(address());
    limit = CHUNK;
    if (!sameChoice(next, choice)) onChoose(next, how);
  }
  function leaveFrom(from: string) {
    leftAt.set(address(), { limit, from });
  }
  // The player takes the lower half of a phone, so the list starts where there is something to hear.
  onMount(() => {
    if (room && !choice.set && matchMedia('(max-width: 700px) and (min-height: 501px)').matches)
      search?.form?.scrollIntoView({ block: 'start' });
  });
  async function comeBack() {
    const left = leftAt.get(address());
    limit = left?.limit ?? CHUNK;
    await tick();
    // Not the old scroll position, because parts of a long list are only measured when seen.
    if (left) focusPlace(left.from)?.scrollIntoView({ block: 'center' });
  }
  $effect(() => {
    if (returned) untrack(() => void comeBack());
  });
  /** The button that was pressed may be gone, so reading goes on at the new list. */
  async function show(change: Partial<SetChoice>, how: 'open' | 'close' = 'open', from?: string) {
    choose(change, how, from);
    await tick();
    resultHeading?.focus({ preventScroll: true });
    resultHeading?.scrollIntoView({ block: 'start' });
  }
  /** For a button that disappears with what it closes. The search field stays in view. */
  async function close(change: Partial<SetChoice>) {
    choose(change, 'close');
    await tick();
    (resultHeading ?? knownHeading)?.focus();
  }
  /** The same artist often plays both weekends. */
  const weekendOf = ({ title }: FestivalSet) => {
    const number = /\b(?:weekend ?|we|w)(\d)\b/i.exec(title)?.[1];
    // The two never stand on different lines.
    return number && `Weekend\u00a0${number}`;
  };
  /** Leads to the artist's other sets, when there are any. */
  function moreBy(set: FestivalSet) {
    const key = normalized(set.artist);
    return key !== choice.artist && setsBy(everything, key).length > 1
      ? () => void show({ ...EVERY_SET, artist: key }, 'open', set.videoId)
      : undefined;
  }
  function clearSearch() {
    choose({ query: '', artist: '' }, 'close');
    search?.focus();
  }
  async function play(set: FestivalSet) {
    if (busy || playing) return;
    failed = message = '';
    failedAt = set.videoId;
    if (full) {
      failed = 'The queue in this room is full. Remove a song to make room for a set.';
      return;
    }
    playing = set.videoId;
    if (!room) leaveFrom(set.videoId);
    try {
      await onPlay(set);
      if (room)
        message = pendingIds.includes(set.videoId)
          ? `${set.artist} was sent to the host for approval.`
          : `${set.artist} is in the queue.`;
    } catch (error) {
      failed = error instanceof Error ? error.message : 'The set could not be added. Try again.';
    } finally {
      playing = '';
    }
  }
  /** The first button there that works gets the keyboard, and the page stays where it is. */
  function focusPlace(id: string) {
    const item = document.querySelector(`#set-results [data-place="${CSS.escape(id)}"]`);
    const control = item?.querySelector<HTMLElement>(':is(button, a):not(:disabled)');
    control?.focus({ preventScroll: true });
    return control;
  }
  function closeFailure() {
    failed = '';
    if (!focusPlace(failedAt)) (resultHeading ?? knownHeading)?.focus({ preventScroll: true });
  }
  /** A phone shows part of the row, so a choice from a link is moved into it. */
  const showChosen = (chosen: unknown) => (row: HTMLElement) => {
    void chosen;
    const chip = row.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!chip) return;
    const { left, width: wide } = chip.getBoundingClientRect(),
      frame = row.getBoundingClientRect();
    if (left < frame.left || left + wide > frame.right)
      row.scrollLeft += left - frame.left - (frame.width - wide) / 2;
  };
  let forget: ReturnType<typeof setTimeout> | undefined;
  async function copy(link: SetChoice, name: string) {
    clearTimeout(forget);
    failed = message = '';
    const url = setsLink(location.origin, link);
    try {
      await navigator.clipboard.writeText(url);
      copied = link.set || 'list';
      message = `Link to ${name} copied.`;
      forget = setTimeout(() => (copied = message = ''), 4000);
    } catch {
      failedAt = link.set;
      failed = `This browser did not copy the link. It is ${url}`;
    }
  }
  async function showMore() {
    const next = shown.length;
    limit += CHUNK;
    await tick();
    document.querySelectorAll<HTMLElement>('#set-results .cover')[next]?.focus();
  }
  /** Shows more before somebody reaches the end. The button is there without it. */
  function whenNear(node: HTMLElement) {
    const observer = new IntersectionObserver(
      async ([entry]) => {
        if (!entry?.isIntersecting) return;
        limit += CHUNK;
        await tick();
        // Asked again, because the end can still be near on a large screen.
        observer.unobserve(node);
        if (node.isConnected) observer.observe(node);
      },
      { rootMargin: '800px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }
</script>

{#snippet card(set: FestivalSet, where: (string | number | undefined)[])}
  <SetCard
    {set}
    where={[...where, weekendOf(set)].filter(Boolean).join(' · ')}
    {action}
    href={place === 'discord' ? discordLink(set) : undefined}
    disabled={busy || Boolean(playing)}
    active={playing === set.videoId}
    queued={place === 'room' && inQueue.has(set.videoId)}
    pending={place === 'room' && pending.has(set.videoId)}
    copied={copied === set.videoId}
    onPlay={() => (place === 'room' ? void play(set) : leaveFrom(set.videoId))}
    onArtist={moreBy(set)}
    onCopy={() => void copy({ ...EVERY_SET, set: set.videoId }, set.artist)}
  />
{/snippet}

{#snippet places()}
  <fieldset class="places">
    <legend>Play in</legend>
    <label>
      <input type="radio" name="set-place" value="room" bind:group={place} />
      <span><Icon name="headphones" size={16} />{room ? 'This room' : 'New room'}</span>
    </label>
    <label>
      <input type="radio" name="set-place" value="discord" bind:group={place} />
      <span><Icon name="music" size={16} />Discord</span>
    </label>
  </fieldset>
{/snippet}

<section class="sets" aria-labelledby="sets-title" bind:clientWidth={width}>
  <PageToolbar
    title="Festival sets"
    id="sets-title"
    description={`${total} full sets from official uploads. Pick one and hear it together.`}
    actions={places}
  />

  {#if shared}
    <article class="shared" aria-labelledby="shared-title">
      <TrackThumbnail image={`https://i.ytimg.com/vi/${shared.videoId}/mqdefault.jpg`} />
      <div>
        <p class="shared-note">Shared with you</p>
        <h2 id="shared-title">{shared.artist}</h2>
        <p>
          {[`${shared.eventName} ${shared.year}`, shared.stage, weekendOf(shared)]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <div class="shared-actions">
          {#if place === 'discord'}<a class="button primary" href={discordLink(shared)}>
              <Icon name="play" size={18} />Play in Discord
            </a>{:else}<button
              class="button primary"
              disabled={busy ||
                Boolean(playing) ||
                inQueue.has(shared.videoId) ||
                pending.has(shared.videoId)}
              onclick={() => void play(shared)}
            >
              <Icon name={room ? 'add' : 'play'} size={18} />{inQueue.has(shared.videoId)
                ? 'In the queue'
                : pending.has(shared.videoId)
                  ? 'Waiting for the host'
                  : room
                    ? 'Add to this room'
                    : 'Play in a new room'}
            </button>{/if}
          <button class="button secondary" onclick={() => void close({ set: '' })}> Close </button>
        </div>
      </div>
    </article>
  {:else if choice.set}<p class="note gone" role="status">
      The set in this link is not listed any more. Here are all the others.
    </p>{/if}

  <form
    class="search"
    role="search"
    onsubmit={(event) => {
      event.preventDefault();
      resultHeading?.focus();
    }}
  >
    <label class="sr-only" for="set-search">Find an artist, festival, stage or year</label>
    <Icon name="search" />
    <input
      id="set-search"
      type="search"
      bind:this={search}
      value={artist ?? choice.query}
      oninput={(event) =>
        choose({ query: event.currentTarget.value, artist: '', artists: false }, 'typing')}
      placeholder="Artist, festival, stage or year"
      maxlength="120"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      enterkeyhint="search"
      aria-controls="set-results"
    />
    {#if artist || choice.query}<button
        type="button"
        aria-label="Clear search"
        onclick={clearSearch}
      >
        <Icon name="close" size={18} />
      </button>{/if}
  </form>

  <div class="chips" role="group" aria-label="Festival" {@attach showChosen(choice.festival)}>
    <button aria-pressed={!festival} onclick={() => choose({ festival: '', year: 0 }, 'close')}>
      All festivals
    </button>
    {#each FESTIVALS as { id, name } (id)}
      <button
        aria-pressed={festival?.id === id}
        onclick={() => choose({ festival: id, year: 0, set: '' })}
      >
        {name}
      </button>
    {/each}
  </div>
  <div class="second" {@attach showChosen(choice.year)}>
    <div class="chips small" role="group" aria-label="Year">
      <button aria-pressed={!year} onclick={() => choose({ year: 0 }, 'close')}>All years</button>
      {#each years as value (value)}
        <button aria-pressed={year === value} onclick={() => choose({ year: value, set: '' })}>
          {value}
        </button>
      {/each}
    </div>
    <button
      class="by-artist"
      aria-pressed={choice.artists}
      onclick={() =>
        choose(
          { artists: !choice.artists, artist: '', query: '', set: '' },
          choice.artists ? 'close' : 'open',
        )}
    >
      <Icon name="users" size={16} />Artists A to Z
    </button>
  </div>

  {#if full && place === 'room'}<p class="note" role="status">
      The queue in this room is full. Remove a song to make room for a set.
    </p>{/if}
  {#if failed}<div class={['toast failure', { beside: room }]} role="alert">
      <p>{failed}</p>
      <button aria-label="Close message" onclick={closeFailure}>
        <Icon name="close" size={18} />
      </button>
    </div>{/if}
  <p class={['toast', { beside: room }]} role="status">{message}</p>

  <div id="set-results">
    {#if browsing}
      <section class="row" aria-labelledby="known-title">
        <div class="row-heading">
          <h2 id="known-title" bind:this={knownHeading} tabindex="-1">Big names</h2>
          <button class="more" onclick={() => turn++}>
            <Icon name="shuffle" size={15} />Show others
          </button>
        </div>
        <ul class="covers" style:--columns={columns}>
          {#each featuredSets(turn).slice(0, columns) as set (set.videoId)}
            {@render card(set, [`${set.eventName} ${set.year}`])}
          {/each}
        </ul>
      </section>
      {#each FESTIVALS as { id, name, count: size, years: [newest] } (id)}
        <section class="row" aria-labelledby={`festival-${id}`}>
          <div class="row-heading" data-place={id}>
            <h2 id={`festival-${id}`}>{name} <span>{newest}</span></h2>
            <button
              class="more"
              aria-label={`See all ${size} sets from ${name}`}
              onclick={() => void show({ festival: id, set: '' }, 'open', id)}
            >
              All {size} sets <Icon name="arrow" size={15} />
            </button>
          </div>
          <ul class="covers" style:--columns={columns}>
            {#each highlights(concertSets(id), columns) as set (set.videoId)}
              {@render card(set, [set.stage, set.year === newest ? '' : set.year])}
            {/each}
          </ul>
        </section>
      {/each}
    {:else}
      <div class="row-heading result-heading">
        <div>
          <h2 bind:this={resultHeading} tabindex="-1">{title}</h2>
          <p role="status">
            {choice.artists ? `${artists.length.toLocaleString('en')} artists` : summary}
          </p>
        </div>
        <button
          class="more"
          onclick={() => void copy({ ...choice, set: '' }, choice.artists ? 'this list' : title)}
        >
          <Icon name={copied === 'list' ? 'check' : 'link'} size={16} />{copied === 'list'
            ? 'Copied'
            : 'Copy link'}
        </button>
      </div>
      {#if choice.artists}
        <nav class="letters" aria-label="First letter">
          {#each letters as [letter] (letter)}
            <a
              href={`#artists-${letter === '#' ? 'other' : letter}`}
              data-sveltekit-reload
              onclick={(event) => {
                // An address with a part of the page in it would end up in shared links.
                event.preventDefault();
                const heading = document.getElementById(
                  `artists-${letter === '#' ? 'other' : letter}`,
                );
                heading?.focus({ preventScroll: true });
                heading?.scrollIntoView({ block: 'start' });
              }}
            >
              {letter}
            </a>
          {/each}
        </nav>
        {#each letters as [letter, entries] (letter)}
          <section class="letter" aria-labelledby={`artists-${letter === '#' ? 'other' : letter}`}>
            <h3 id={`artists-${letter === '#' ? 'other' : letter}`} tabindex="-1">{letter}</h3>
            <ul>
              {#each entries as { key, name, count: size } (key)}
                <li data-place={key}>
                  <button
                    onclick={() =>
                      void show({ artist: key, artists: false, query: '' }, 'open', key)}
                  >
                    <span>{name}</span><small>{size}<span class="sr-only"> sets</span></small>
                  </button>
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      {:else if !found.sets.length}
        <div class="nothing">
          <p>
            {artist ? `No set by ${artist}` : 'No set'} matches{scope ? ` in ${scope}` : ''}. Try
            another name{scope ? ', or look everywhere.' : '.'}
          </p>
          {#if scope}<button
              class="button secondary"
              onclick={() => void show({ festival: '', year: 0 }, 'close')}
            >
              Search all festivals
            </button>{:else}<button
              class="button secondary"
              onclick={() => void close({ ...EVERY_SET })}
            >
              Show all sets
            </button>{/if}
        </div>
      {:else}
        {#each groups as group (group.year)}
          {#if group.year}<h3 class="year">{group.year}</h3>{/if}
          <ul class="covers grid">
            {#each group.sets as set (set.videoId)}
              {@render card(
                set,
                festival && !artist
                  ? [set.stage, byYear || year ? '' : set.year]
                  : [byYear || year ? set.eventName : `${set.eventName} ${set.year}`],
              )}
            {/each}
          </ul>
        {/each}
        {#if shown.length < found.sets.length}
          <div class="further" {@attach whenNear}>
            <button class="button secondary" onclick={() => void showMore()}>Show more sets</button>
            <p>{shown.length} of {count}</p>
          </div>
        {/if}
      {/if}
    {/if}
  </div>
  <p class="fine-print">
    Sets play through YouTube. Whether one plays on a website is up to its uploader.
  </p>
</section>

<style>
  .sets {
    min-width: 0;
  }
  .sets > :global(.page-toolbar) {
    margin-bottom: 22px;
  }
  .places {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    margin: 0;
    padding: 4px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .places legend {
    float: left;
    padding: 0 8px 0 12px;
    color: var(--muted);
    font-size: var(--body-size);
  }
  .places label {
    position: relative;
    display: block;
    margin: 0;
  }
  .places input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .places label > span {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--control-radius);
    color: var(--muted);
    font-size: var(--control-font);
    font-weight: 600;
    white-space: nowrap;
  }
  .places input:checked + span {
    background: var(--surface-hover);
    color: var(--text);
  }
  .places input:focus-visible + span {
    outline: 2px solid var(--red);
    outline-offset: 1px;
  }
  .shared {
    display: grid;
    grid-template-columns: minmax(0, 380px) minmax(0, 1fr);
    align-items: center;
    gap: clamp(18px, 2vw, 40px);
    margin-bottom: 22px;
    padding: var(--panel-space);
    border: 1px solid var(--tint-line);
    border-radius: var(--panel-radius);
    background: linear-gradient(120deg, var(--tint), var(--surface) 65%);
  }
  .shared :global(.track-thumbnail) {
    width: 100%;
    border-radius: var(--radius);
  }
  .shared h2 {
    font-size: clamp(26px, 2.2vw, 46px);
    letter-spacing: -0.04em;
    line-height: 1.15;
    overflow-wrap: anywhere;
  }
  .shared p {
    margin: 8px 0 0;
    color: var(--muted);
    font-size: var(--body-size);
    line-height: 1.5;
  }
  .shared .shared-note {
    margin: 0 0 6px;
    color: var(--red-bright);
    font-weight: 600;
  }
  .shared-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 20px;
  }
  .search {
    position: relative;
    scroll-margin-top: 12px;
  }
  .search > :global(svg) {
    position: absolute;
    left: 18px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--muted);
    pointer-events: none;
  }
  .search input {
    width: 100%;
    min-height: clamp(54px, 2.6vw, 72px);
    padding: 0 56px 0 52px;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius);
    background: var(--field);
    color: inherit;
    font: inherit;
    font-size: clamp(16px, 0.85vw, 23px);
  }
  .search input::-webkit-search-cancel-button {
    display: none;
  }
  .search input:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: 2px;
  }
  .search button {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: var(--control-radius);
    background: none;
    color: var(--muted);
  }
  .search button:hover {
    color: var(--text);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    margin-top: 14px;
  }
  .chips button,
  .by-artist {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 14px;
    border: 1px solid var(--line-strong);
    border-radius: 99px;
    background: none;
    color: var(--text-soft);
    font-size: var(--body-size);
    font-weight: 600;
    white-space: nowrap;
  }
  .chips button:hover,
  .by-artist:hover {
    border-color: var(--line-strong);
    background: var(--surface-raised);
  }
  .chips [aria-pressed='true'],
  .by-artist[aria-pressed='true'] {
    border-color: var(--line-strong);
    background: var(--surface-hover);
    color: var(--text);
  }
  .second {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px 24px;
    margin-top: 8px;
  }
  .small {
    margin: 0;
    gap: 2px;
  }
  .small button {
    padding: 0 14px;
    border-color: transparent;
    color: var(--muted);
  }
  .small [aria-pressed='true'] {
    border-color: var(--line);
    background: var(--surface-hover);
    color: var(--text);
  }
  .note {
    margin: 16px 0 0;
    padding: 12px 16px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--surface);
    color: var(--muted);
    font-size: 14px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .gone {
    margin: 0 0 16px;
  }
  /* In view on every list, however far somebody has scrolled. */
  .toast {
    position: fixed;
    left: 50%;
    bottom: calc(24px + var(--dock-space, 0px) + env(safe-area-inset-bottom));
    z-index: 30;
    width: max-content;
    max-width: min(clamp(420px, 24vw, 640px), calc(100vw - 40px));
    padding: 12px 20px;
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    background: var(--solid);
    box-shadow: 0 12px 40px #0009;
    font-size: var(--body-size);
    font-weight: 600;
    line-height: 1.45;
    transform: translateX(-50%);
  }
  /* Wide enough for the player in its corner and this in the middle. */
  @media (min-width: 1400px) {
    .toast {
      bottom: 24px;
    }
  }
  @media (max-width: 700px) and (min-height: 501px) {
    .toast {
      bottom: calc(12px + var(--dock-space, 0px) + env(safe-area-inset-bottom));
    }
  }
  /* A phone on its side has no room above the player, so this stands beside it. */
  @media (min-width: 520px) and (max-height: 500px) {
    .toast.beside {
      left: max(12px, env(safe-area-inset-left));
      bottom: max(12px, env(safe-area-inset-bottom));
      max-width: min(420px, calc(100vw - 396px));
      transform: none;
    }
  }
  .toast:empty {
    visibility: hidden;
  }
  .failure {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 8px 8px 18px;
    border-color: var(--tint-line);
    border-radius: var(--radius);
    background: linear-gradient(var(--tint), var(--tint)) var(--solid);
    color: var(--red-bright);
  }
  .failure p {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .failure button {
    flex: 0 0 44px;
    display: grid;
    place-items: center;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: var(--control-radius);
    background: none;
    color: inherit;
  }
  .failure button:hover {
    background: var(--surface-hover);
  }
  #set-results {
    margin-top: 30px;
  }
  .row {
    margin-top: clamp(34px, 2.6vw, 64px);
  }
  .row:first-child {
    margin-top: 0;
  }
  .row-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px 20px;
    margin-bottom: 12px;
  }
  .row-heading h2 {
    font-size: var(--panel-title);
    line-height: 1.25;
    letter-spacing: -0.035em;
    overflow-wrap: anywhere;
  }
  .row-heading h2 span {
    color: var(--red);
  }
  .row-heading h2:focus {
    outline: none;
  }
  .result-heading {
    align-items: flex-start;
    margin-bottom: 20px;
    scroll-margin-top: 20px;
  }
  .result-heading h2 {
    font-size: clamp(26px, 1.8vw, 42px);
    scroll-margin-top: 24px;
  }
  .result-heading p {
    margin-top: 4px;
    color: var(--muted);
    font-size: var(--body-size);
    line-height: 1.5;
  }
  .more {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 4px;
    border: 0;
    background: none;
    color: var(--muted);
    font-size: clamp(13px, 0.62vw, 17px);
    font-weight: 600;
  }
  .more:hover {
    color: var(--text);
  }
  .covers {
    display: grid;
    grid-template-columns: repeat(var(--columns, 6), minmax(0, 1fr));
    gap: clamp(22px, 1.5vw, 36px) 18px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .grid {
    grid-template-columns: repeat(auto-fill, minmax(max(212px, 100% / 9), 1fr));
  }
  .year {
    margin: 34px 0 14px;
    font-size: var(--panel-title);
    letter-spacing: -0.03em;
  }
  .result-heading + .year {
    margin-top: 0;
  }
  .further {
    display: grid;
    justify-items: center;
    gap: 10px;
    margin-top: 34px;
    color: var(--muted);
    font-size: var(--body-size);
  }
  .nothing {
    display: grid;
    justify-items: center;
    gap: 18px;
    padding: 56px 20px;
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    background: var(--surface);
    color: var(--muted);
    font-size: var(--body-size);
    line-height: 1.6;
    text-align: center;
  }
  .letters {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-bottom: 28px;
  }
  .letters a {
    display: grid;
    place-items: center;
    min-width: clamp(44px, 2vw, 72px);
    height: clamp(44px, 2vw, 72px);
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--surface);
    font-size: var(--body-size);
    font-weight: 650;
  }
  .letters a:hover {
    border-color: var(--red);
  }
  .letter {
    display: grid;
    grid-template-columns: clamp(44px, 4vw, 90px) minmax(0, 1fr);
    padding: 14px 0;
    border-top: 1px solid var(--line);
    scroll-margin-top: 0;
    content-visibility: auto;
    contain-intrinsic-size: auto 400px;
  }
  .letter h3 {
    color: var(--red);
    font-size: var(--panel-title);
    line-height: 44px;
    scroll-margin-top: 24px;
  }
  .letter h3:focus {
    outline: none;
  }
  .letter ul {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(max(230px, 100% / 8), 1fr));
    gap: 0 18px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .letter button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    min-height: 44px;
    padding: 6px 10px;
    border: 0;
    border-radius: var(--control-radius);
    background: none;
    color: inherit;
    font-size: clamp(15px, 0.7vw, 19px);
    line-height: 1.35;
    text-align: left;
    overflow-wrap: anywhere;
  }
  .letter button:hover {
    background: var(--surface-raised);
  }
  .letter small {
    color: var(--muted);
    font-size: 0.85em;
    font-variant-numeric: tabular-nums;
  }
  .fine-print {
    margin-top: 44px;
    color: var(--muted);
    font-size: clamp(12px, 0.55vw, 16px);
    line-height: 1.6;
  }
  @media (max-width: 760px) {
    .places {
      width: 100%;
    }
    .places label {
      flex: 1;
    }
    .places label > span {
      padding: 0 8px;
    }
    .shared {
      grid-template-columns: minmax(0, 1fr);
    }
    /* Rows run to the edge of the screen, so the next one shows that there is more. */
    .chips,
    .row .covers {
      flex-wrap: nowrap;
      margin-inline: calc(-1 * var(--app-space));
      padding-inline: var(--app-space);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .chips button,
    .by-artist {
      font-size: 14px;
    }
    /* One row to swipe through as well, with the list of artists first. */
    .second {
      margin-inline: calc(-1 * var(--app-space));
      padding-inline: var(--app-space);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .by-artist {
      order: -1;
    }
    .small {
      margin: 0;
      padding: 0;
      overflow: visible;
    }
    .row .covers {
      grid-template-columns: none;
      grid-auto-flow: column;
      grid-auto-columns: min(62vw, 260px);
      gap: 14px;
      padding-block: 4px;
      scroll-snap-type: x mandatory;
      scroll-padding-inline: var(--app-space);
    }
    .row .covers > :global(li) {
      scroll-snap-align: start;
    }
    .grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 20px 12px;
    }
    .letter ul {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
