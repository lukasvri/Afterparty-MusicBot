<script lang="ts">
  import { onMount } from 'svelte';
  import { browserStorage } from '../../../../../lib/browser-storage.ts';
  import { loadYoutube, type Player, type PlayerEvent } from '../../../../../lib/youtube-player.ts';

  /**
   * The song of the round in YouTube's own player. YouTube's rules decide the shape: it is always
   * in sight, at least 200 pixels high, never covered, and starts by itself only while it is seen.
   */
  let {
    round,
    video,
    title,
    elapsed,
  }: {
    round: string;
    video: { id: string; start: number };
    title: string;
    elapsed: number;
  } = $props();
  const CHOICE = 'afterparty-game-video';
  let here = $state(true),
    message = $state(''),
    failed = $state(false);
  let frame = $state<HTMLDivElement>(),
    slot = $state<HTMLDivElement>();
  let player: Player | undefined,
    ready = false,
    seen = false,
    generation = 0,
    playing = '',
    opening = false,
    placed = '';

  function play() {
    if (!player || !ready || !seen || playing === round) return;
    playing = round;
    message = '';
    // Somebody who joins late hears the same part as the others.
    const startSeconds = video.start + Math.max(0, Math.floor(elapsed));
    player.loadVideoById({ videoId: video.id, startSeconds });
  }
  function stop() {
    generation++;
    ready = opening = false;
    playing = '';
    try {
      player?.destroy();
    } catch {
      /* The player is already gone. */
    }
    player = undefined;
  }
  async function open() {
    if (player || opening) return;
    const mine = generation;
    message = '';
    failed = false;
    opening = true;
    try {
      await loadYoutube();
    } catch {
      if (mine === generation) {
        failed = true;
        message = 'YouTube did not load. You can still answer.';
      }
      return;
    } finally {
      if (mine === generation) opening = false;
    }
    if (mine !== generation || !slot || !window.YT) return;
    player = new window.YT.Player(slot, {
      width: '100%',
      height: '100%',
      playerVars: { playsinline: 1, controls: 1, rel: 0, origin: location.origin },
      events: {
        onReady: () => {
          if (mine !== generation) return;
          ready = true;
          play();
        },
        onAutoplayBlocked: () => {
          if (mine === generation) message = 'Press play in the video to hear the song.';
        },
        onError: (_event: PlayerEvent) => {
          if (mine === generation)
            message = 'This video does not play here. You can still answer, or vote to skip.';
        },
      },
    });
  }
  function choose(value: boolean) {
    here = value;
    browserStorage.set(CHOICE, value ? 'on' : 'off');
    message = '';
  }
  onMount(() => {
    here = browserStorage.get(CHOICE) !== 'off';
  });
  $effect(() => {
    if (!here || !slot || !frame) return;
    const watch = new IntersectionObserver(
      ([entry]) => {
        seen = entry.intersectionRatio >= 0.5;
        play();
      },
      { threshold: [0, 0.5, 1] },
    );
    watch.observe(frame);
    void open();
    return () => {
      watch.disconnect();
      seen = false;
      stop();
    };
  });
  $effect(() => {
    // The page gets a new state every few seconds. Only a new round moves the page.
    if (!frame || placed === round) return;
    placed = round;
    // On a phone the video and the answer only just fit, so each round starts with the video on top.
    if (innerWidth < 800) frame.scrollIntoView({ block: 'start' });
    else if (!seen) frame.scrollIntoView({ block: 'nearest' });
    if (failed) void open();
    play();
  });
</script>

<div class="year-video">
  {#if here}
    <div class="frame" bind:this={frame}>
      {#key here}<div bind:this={slot}></div>{/key}
    </div>
    {#if message}<p role="status">{message}</p>{/if}
    {#if failed}<button type="button" class="where" onclick={() => void open()}>
        Try the video again
      </button>{/if}
  {:else}
    <p class="elsewhere">Now playing: <strong>{title}</strong></p>
  {/if}
  <button type="button" class="where" onclick={() => choose(!here)}>
    {here ? 'We listen on another screen' : 'Play the songs on this screen'}
  </button>
</div>

<style>
  .year-video {
    margin-bottom: 24px;
  }
  .frame {
    width: 100%;
    aspect-ratio: 16 / 9;
    min-height: 200px;
    background: #000;
    scroll-margin-top: 12px;
  }
  .frame :global(iframe) {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
  }
  p {
    margin: 12px 0 0;
    color: var(--muted);
    font-size: var(--control-font);
    line-height: 1.6;
  }
  .elsewhere {
    margin: 0;
    color: var(--muted);
  }
  .elsewhere strong {
    color: var(--text);
  }
  .where {
    min-height: 44px;
    margin-right: 20px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--muted);
    font: inherit;
    font-size: clamp(13px, 0.5vw, 20px);
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .where:hover {
    color: var(--text);
  }
  .where:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
</style>
