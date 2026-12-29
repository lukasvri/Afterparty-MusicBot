<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import { FEATURED_SETS, type FestivalSet } from '#lib/library/set-search.ts';
  import { concertSets, featuredSets } from '#lib/library/set-index.ts';
  let {
    busy,
    onStart,
    onAll,
  }: {
    busy: boolean;
    onStart: (set: FestivalSet) => Promise<void> | void;
    onAll: () => void;
  } = $props();
  const total = concertSets().length.toLocaleString('en');
  // Another selection every day, and on request.
  let turn = $state(Math.floor(Date.now() / 86_400_000));
  let starting = $state('');
  const sets = $derived(featuredSets(turn));
  async function start(set: FestivalSet) {
    starting = set.videoId;
    try {
      await onStart(set);
    } finally {
      starting = '';
    }
  }
</script>

<section class="shelf" aria-labelledby="shelf-title">
  <div class="shelf-heading">
    <div>
      <h2 id="shelf-title">Start with a festival set</h2>
      <p>Opens a private room and plays the full set. Invite your people when it is on.</p>
    </div>
    <div class="shelf-actions">
      <button class="button secondary" onclick={() => turn++}>
        <Icon name="shuffle" size={16} />Show others
      </button>
      <button class="button secondary" onclick={onAll}>
        All {total} sets <Icon name="arrow" size={16} />
      </button>
    </div>
  </div>
  <ul style:--sets={FEATURED_SETS / 2}>
    {#each sets as set (set.videoId)}
      <li>
        <button
          class="set"
          disabled={busy}
          aria-busy={starting === set.videoId}
          aria-label={`Play ${set.artist}, ${set.eventName} ${set.year}`}
          onclick={() => void start(set)}
        >
          <span class="cover">
            <TrackThumbnail image={`https://i.ytimg.com/vi/${set.videoId}/mqdefault.jpg`} />
            <span class="play"><Icon name="play" size={20} /></span>
          </span>
          <strong>{set.artist}</strong>
          <span class="event">
            {starting === set.videoId ? 'Opening the room…' : `${set.eventName} ${set.year}`}
          </span>
        </button>
      </li>
    {/each}
  </ul>
</section>

<style>
  .shelf-heading {
    display: flex;
    align-items: end;
    justify-content: space-between;
    gap: 16px 24px;
    margin-bottom: 18px;
  }
  h2 {
    font-size: var(--panel-title);
    letter-spacing: -0.04em;
  }
  p {
    margin-top: 6px;
    color: var(--muted);
    font-size: var(--body-size);
    line-height: 1.55;
  }
  .shelf-actions {
    flex-shrink: 0;
    display: flex;
    gap: 10px;
  }
  .shelf-actions .button {
    gap: 8px;
  }
  ul {
    display: grid;
    grid-template-columns: repeat(var(--sets), minmax(0, 1fr));
    gap: 22px 16px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .set {
    width: 100%;
    display: block;
    padding: 0;
    border: 0;
    border-radius: var(--radius);
    background: none;
    color: inherit;
    text-align: left;
    font: inherit;
  }
  .cover {
    position: relative;
    display: block;
    margin-bottom: 10px;
  }
  .cover :global(.track-thumbnail) {
    width: 100%;
    border-radius: var(--radius);
  }
  .cover :global(img) {
    transition: transform 0.35s ease;
  }
  .play {
    position: absolute;
    right: 10px;
    bottom: 10px;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: #0b0b0ecc;
    color: var(--text);
    transition: background 0.2s ease;
  }
  .set:hover:not(:disabled) .play,
  .set[aria-busy='true'] .play {
    background: var(--red);
  }
  .set:hover:not(:disabled) :global(img) {
    transform: scale(1.04);
  }
  .set:hover:not(:disabled) :global(.track-thumbnail) {
    border-color: var(--red);
  }
  .set:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: 4px;
  }
  .set:disabled {
    opacity: 0.55;
  }
  .set[aria-busy='true'] {
    opacity: 1;
  }
  strong,
  .event {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    line-height: 1.45;
  }
  strong {
    font-size: clamp(15px, 0.85vw, 22px);
  }
  .event {
    color: var(--muted);
    font-size: clamp(13px, 0.7vw, 18px);
  }
  @media (max-width: 800px) {
    .shelf-heading {
      align-items: start;
      flex-direction: column;
    }
    /* One row to swipe through. It runs to the edge, so the next cover shows there is more. */
    ul {
      grid-template-columns: none;
      grid-auto-flow: column;
      grid-auto-columns: min(62vw, 260px);
      gap: 12px;
      margin-inline: -20px;
      padding: 4px 20px 12px;
      overflow-x: auto;
      scroll-snap-type: x mandatory;
      scroll-padding-inline: 20px;
      scrollbar-width: none;
    }
    li {
      scroll-snap-align: start;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .cover :global(img),
    .play {
      transition: none;
    }
  }
</style>
