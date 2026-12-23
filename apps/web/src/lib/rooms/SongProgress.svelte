<script lang="ts">
  import type { Video } from '../../../../../lib/types.ts';
  import { time } from '../../../../../lib/types.ts';
  import { playbackShare } from './queue-time.ts';
  let { song, position }: { song: Video; position: number } = $props();
  const total = $derived(Math.floor(song.duration));
  // Whole seconds keep the page still between the shared clock's quarter-second ticks.
  const played = $derived(Math.max(0, Math.min(total, Math.floor(position))));
</script>

{#if song.live}
  <p class="live">LIVE</p>
{:else if total > 0}
  <div class="song-progress">
    <span>{time(played)}</span>
    <div
      class="track"
      role="progressbar"
      aria-label="Song progress"
      aria-valuemin="0"
      aria-valuemax={total}
      aria-valuenow={played}
      aria-valuetext={`${time(played)} of ${time(total)}`}
    >
      <span style:transform={`scaleX(${playbackShare(played, total)})`}></span>
    </div>
    <span>{time(total)}</span>
  </div>
{/if}

<style>
  .song-progress {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: calc(2 * var(--u, 6px));
    width: 100%;
    color: var(--muted);
    font-size: var(--tv-small, 12px);
    font-variant-numeric: tabular-nums;
  }
  .track {
    height: calc(0.7 * var(--u, 5.72px));
    overflow: hidden;
    border-radius: 99px;
    background: var(--surface-hover);
  }
  .track > span {
    display: block;
    height: 100%;
    background: var(--red);
    transform-origin: left;
    transition: transform 1s linear;
  }
  .live {
    margin: 0;
    color: var(--muted);
    font-size: var(--tv-small, 12px);
    font-weight: 700;
    letter-spacing: 1px;
  }
</style>
