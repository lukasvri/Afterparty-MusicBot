<script lang="ts">
  import type { Video } from '../../../../../lib/types.ts';
  import { time } from '../../../../../lib/types.ts';
  import TrackThumbnail from './TrackThumbnail.svelte';
  let { video, index }: { video: Video; index?: number } = $props();
</script>

<!-- Number, cover and text of one song. The row that holds them owns the layout. -->
{#if index !== undefined}
  <span class="track-number">{String(index + 1).padStart(2, '0')}</span>
{/if}
<span class="cover">
  <TrackThumbnail image={video.image} />
  <span class="duration">{video.live ? 'LIVE' : time(video.duration)}</span>
</span>
<div class="track-info">
  <strong title={video.title}>{video.title}</strong><span title={video.artist}>
    {video.artist}
  </span>
</div>

<style>
  .cover {
    position: relative;
    display: block;
    flex-shrink: 0;
  }
  .duration {
    position: absolute;
    right: 4px;
    bottom: 4px;
    padding: 1px 4px;
    border-radius: 4px;
    background: #0c0d10e6;
    color: var(--text);
    font-size: 11px;
    line-height: 1.4;
  }
  .track-info strong {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    line-height: 1.4;
  }
  .track-info > span {
    line-height: 1.4;
  }
</style>
