<script lang="ts">
  import type { Snippet } from 'svelte';
  /** Active rooms never download the drawing, and its action works while it loads or fails. */
  let { composition, action }: { composition: 'welcome' | 'room'; action?: Snippet } = $props();
</script>

{#await import('./ConcertScenery.svelte')}
  {#if action}<div class="scene-fallback">{@render action()}</div>{/if}
{:then { default: ConcertScenery }}
  <ConcertScenery {composition} {action} />
{:catch}
  {#if action}<div class="scene-fallback">{@render action()}</div>{/if}
{/await}

<style>
  .scene-fallback {
    aspect-ratio: 16 / 9;
    display: grid;
    place-items: center;
  }
</style>
