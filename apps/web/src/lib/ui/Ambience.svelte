<script lang="ts">
  import { coverSource } from './TrackThumbnail.svelte';
  /** The colours of the current cover, spread softly behind the page. Its shell needs `isolation: isolate`. */
  let { image }: { image: string } = $props();
  let failed = $state('');
  const source = $derived(coverSource(image));
</script>

{#if source && failed !== source}
  <div class="ambience" aria-hidden="true">
    {#key source}
      <img
        src={source}
        alt=""
        decoding="async"
        referrerpolicy="no-referrer"
        onerror={() => (failed = source)}
      />
    {/key}
  </div>
{/if}

<style>
  .ambience {
    position: fixed;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
    mask-image: linear-gradient(#000, #0006 70%, transparent);
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    /* Dark enough for muted text on it, also when the cover is white. */
    filter: blur(80px) saturate(1.5) brightness(0.24);
    transform: scale(1.25);
  }
  @media (prefers-reduced-motion: no-preference) {
    :global(:root:not([data-motion='off'])) img {
      animation: appear 1.2s ease-out;
    }
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }
</style>
