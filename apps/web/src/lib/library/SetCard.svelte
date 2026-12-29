<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import type { FestivalSet } from './set-search.ts';
  let {
    set,
    where,
    action,
    href,
    disabled,
    active,
    queued,
    pending,
    copied,
    onPlay,
    onArtist,
    onCopy,
  }: {
    set: FestivalSet;
    /** What the card does not repeat from the heading above it. */
    where: string;
    action: string;
    /** A link instead of a press here, for a set that plays in Discord. */
    href?: string;
    disabled: boolean;
    active: boolean;
    queued: boolean;
    /** Sent to the host, who has not said yes. */
    pending: boolean;
    copied: boolean;
    onPlay: () => void;
    /** Absent when there are no other sets to show. */
    onArtist?: () => void;
    onCopy: () => void;
  } = $props();
  const name = $derived(`${set.artist}, ${set.eventName} ${set.year}`);
  const label = $derived(
    queued
      ? `${name}, is in the queue`
      : pending
        ? `${name}, is waiting for the host`
        : `${action} ${name}`,
  );
  const line = $derived(active ? 'One moment…' : pending ? 'Waiting for the host' : where);
</script>

{#snippet cover()}
  <TrackThumbnail image={`https://i.ytimg.com/vi/${set.videoId}/mqdefault.jpg`} />
  <span class="sign">
    <Icon
      name={queued ? 'check' : pending ? 'more' : action === 'Add' ? 'add' : 'play'}
      size={20}
    />
  </span>
{/snippet}

<li class="set-card" data-place={set.videoId}>
  {#if href}
    <a class="cover" {href} aria-label={label} onclick={onPlay}>{@render cover()}</a>
  {:else}
    <button
      class={['cover', { queued }]}
      aria-label={label}
      aria-busy={active}
      disabled={disabled || queued || pending}
      onclick={onPlay}
    >
      {@render cover()}
    </button>
  {/if}
  <div class="about">
    <h4 title={set.title || undefined}>
      {#if onArtist}<button class="artist" title={`All sets by ${set.artist}`} onclick={onArtist}>
          {set.artist}
        </button>{:else}<span class="artist">{set.artist}</span>{/if}
    </h4>
    <button
      class={['copy', { copied }]}
      aria-label={`Copy a link to ${set.artist}, ${set.eventName} ${set.year}`}
      title="Copy link"
      onclick={onCopy}
    >
      <Icon name={copied ? 'check' : 'link'} size={17} />
    </button>
  </div>
  {#if line}<p>{line}</p>{/if}
</li>

<style>
  .set-card {
    min-width: 0;
  }
  .cover {
    position: relative;
    display: block;
    width: 100%;
    padding: 0;
    border: 0;
    border-radius: var(--radius);
    background: none;
    color: inherit;
  }
  .cover :global(.track-thumbnail) {
    width: 100%;
    border-radius: var(--radius);
    transition: border-color 0.2s ease;
  }
  .cover :global(img) {
    transition: transform 0.35s ease;
  }
  .sign {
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
  .cover:hover:not(:disabled) .sign,
  .cover[aria-busy='true'] .sign {
    background: var(--red);
  }
  .cover:hover:not(:disabled) :global(img) {
    transform: scale(1.04);
  }
  .cover:hover:not(:disabled) :global(.track-thumbnail) {
    border-color: var(--red);
  }
  .cover:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: 3px;
  }
  .cover:disabled:not(.queued, [aria-busy='true']) {
    opacity: 0.55;
  }
  .queued .sign {
    background: #10291dee;
    color: var(--online);
  }
  .about {
    display: flex;
    align-items: flex-start;
    gap: 4px;
    margin-top: 6px;
  }
  h4,
  .artist {
    font-size: clamp(15px, 0.8vw, 21px);
    font-weight: 650;
    letter-spacing: -0.01em;
    line-height: 1.4;
  }
  h4 {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }
  .artist {
    display: inline-block;
    max-width: 100%;
    padding: 4px 0;
    border: 0;
    background: none;
    color: inherit;
    font-family: inherit;
    text-align: left;
  }
  button.artist:hover {
    text-decoration: underline;
    text-decoration-color: var(--red);
    text-underline-offset: 4px;
  }
  p {
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    color: var(--muted);
    font-size: clamp(13px, 0.65vw, 17px);
    line-height: 1.45;
  }
  .copy {
    flex: 0 0 44px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -5px -8px -8px 0;
    padding: 0;
    border: 0;
    border-radius: var(--control-radius);
    background: none;
    color: var(--muted);
  }
  .copy:hover {
    background: var(--surface-raised);
    color: var(--text);
  }
  .copied {
    color: var(--online);
  }
  @media (prefers-reduced-motion: reduce) {
    .cover :global(:is(img, .track-thumbnail)),
    .sign {
      transition: none;
    }
  }
</style>
