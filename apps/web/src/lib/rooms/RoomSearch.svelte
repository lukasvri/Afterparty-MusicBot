<script lang="ts">
  import type { createRoomClient, RoomClientState } from './room-client.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import { time } from '../../../../../lib/types.ts';
  let { view, client }: { view: RoomClientState; client?: ReturnType<typeof createRoomClient> } =
    $props();
  let query = $state('');
</script>

<section class="discovery" aria-labelledby="discover-title">
  <div class="section-heading">
    <div>
      <p class="eyebrow red">PASS THE AUX</p>
      <h2 id="discover-title">What’s the next track?</h2>
    </div>
  </div>
  <form
    class="search-form"
    role="search"
    onsubmit={(event) => {
      event.preventDefault();
      void client?.search(query);
    }}
  >
    <label class="sr-only" for="search">Search songs or artists</label><Icon name="search" /><input
      id="search"
      bind:value={query}
      oninput={() => client?.cancelSearch()}
      placeholder="A song, an artist, a whole mood…"
      required
      maxlength="120"
      autocomplete="off"
    /><button class="button primary" disabled={view.searching}>
      {view.searching ? 'Searching…' : 'Find music'}
    </button>
  </form>
  {#if view.searchError}
    <div role="alert" class="search-summary">{view.searchError}</div>
  {:else}<div role="status" class="search-summary">
      {#if view.searching}Looking for your soundtrack…{:else if view.searchIncomplete && !view.results.length}No
        results could be verified yet. Search again to retry.{:else if view.query}{view.results
          .length
          ? `${view.results.length} results for “${view.query}”`
          : `No songs found for “${view.query}”. Try an artist or a different title.`}{:else}Search
        YouTube and add a track to the shared queue.{/if}
      {#if view.searchIncomplete && !view.searching && view.results.length}
        Showing a partial list. Search again for more.{/if}
    </div>{/if}
  {#if view.results.length}<ul class="search-results">
      {#each view.results as video, index (`${video.id}:${index}`)}<li>
          <TrackThumbnail image={video.image} />
          <div class="track-info">
            <strong>{video.title}</strong><span>{video.artist}</span>
          </div>
          <span class="duration">
            {video.live ? 'LIVE' : time(video.duration)}
          </span><button
            class="icon-button add-track"
            aria-label={`Add ${video.title} to queue`}
            disabled={view.busy || view.connection !== 'connected' || video.embeddable === false}
            onclick={() => {
              void client?.add(video.id);
            }}
          >
            <Icon name="add" />
          </button>
        </li>{/each}
    </ul>{/if}
</section>
