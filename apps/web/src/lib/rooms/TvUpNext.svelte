<script lang="ts">
  import type { Video } from '../../../../../lib/types.ts';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import { queueKeys } from './queue-keys.ts';
  let { queue }: { queue: Video[] } = $props();
  const keys = $derived(queueKeys(queue));
</script>

<!-- The next songs, read from the sofa. Rooms and concerts show the same list. -->
{#if queue.length}
  <section class="tv-next" aria-labelledby="tv-next-title">
    <h2 id="tv-next-title">Up next</h2>
    <ol>
      {#each queue.slice(0, 5) as video, index (keys[index])}
        <li>
          <TrackThumbnail image={video.image} />
          <div>
            <strong>{video.title}</strong><span>{video.artist}</span>
          </div>
        </li>
      {/each}
    </ol>
  </section>
{/if}

<style>
  /* Takes only the space the invitation leaves. Songs that do not fit wrap into a
     hidden second column, so a row is never cut in half. */
  .tv-next {
    flex: 1;
    min-height: 0;
    contain: size;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: calc(1.4 * var(--u));
  }
  h2 {
    margin: 0;
    color: var(--muted);
    font-size: var(--tv-body);
    line-height: 1.2;
  }
  ol {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-flow: column wrap;
    gap: calc(1.4 * var(--u));
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    width: 100%;
    display: flex;
    align-items: center;
    gap: calc(1.4 * var(--u));
  }
  li :global(.track-thumbnail) {
    width: calc(11 * var(--u));
    border-radius: calc(0.7 * var(--u));
  }
  li > div {
    min-width: 0;
    flex: 1;
  }
  strong {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    overflow-wrap: anywhere;
    font-size: calc(2.6 * var(--u));
    font-weight: 650;
    line-height: 1.25;
  }
  li span {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
    font-size: var(--tv-small);
    line-height: 1.4;
  }
  @media (max-width: 700px) {
    .tv-next {
      flex: none;
      contain: none;
    }
  }
</style>
