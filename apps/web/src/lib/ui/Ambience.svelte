<script lang="ts">
  import { untrack } from 'svelte';
  import type { Video } from '../../../../../lib/types.ts';
  import { coverSource } from './TrackThumbnail.svelte';
  import { motionStopped } from './motion.ts';
  import { betweenStills, videoStills } from './video-stills.ts';
  /**
   * The colours of the video, from its own pictures: spread behind the whole page, or as light
   * around the video itself. The pixels of a YouTube player cannot be read. A tiny canvas that
   * is drawn large is soft without a blur filter, which a TV would redraw for every frame.
   */
  let {
    video,
    position = 0,
    playing = false,
    halo = false,
  }: { video: Video; position?: number; playing?: boolean; halo?: boolean } = $props();
  let canvas: HTMLCanvasElement;
  const sources = $derived(videoStills(video).map(coverSource).join('\n'));
  const share = $derived(video.duration > 0 ? position / video.duration : 0);
  let pictures = $state.raw<(HTMLImageElement | null)[]>([]);
  $effect(() => {
    const wanted = sources.split('\n');
    const found: (HTMLImageElement | null)[] = wanted.map(() => null);
    let current = true;
    wanted.forEach((source, index) => {
      if (!source) return;
      const picture = new Image();
      picture.referrerPolicy = 'no-referrer';
      picture.decoding = 'async';
      picture.onload = () => {
        // YouTube answers with a small grey picture where it has none.
        if (!current || (index > 0 && picture.naturalWidth <= 120)) return;
        found[index] = picture;
        pictures = [...found];
      };
      picture.onerror = () => {
        // Nothing of the last song stays behind one that has no picture.
        if (current && index === 0) pictures = [...found];
      };
      picture.src = source;
    });
    if (!wanted[0]) pictures = [];
    return () => {
      current = false;
    };
  });
  let steps: HTMLCanvasElement[] = [];
  function draw(strength: number) {
    const target = canvas.getContext('2d');
    if (!target) return;
    const { from, mix } = betweenStills(share, pictures.length);
    const base = pictures[from] ?? pictures[0] ?? pictures.find(Boolean);
    if (!base) {
      if (pictures.length || !sources) target.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    steps = steps.length
      ? steps
      : [16, 32].map((width) =>
          Object.assign(document.createElement('canvas'), { width, height: (width * 9) / 16 }),
        );
    const [small, middle] = steps as [HTMLCanvasElement, HTMLCanvasElement];
    const first = small.getContext('2d'),
      second = middle.getContext('2d');
    if (!first || !second) return;
    const now = motionStopped() ? 0 : performance.now() / 1000;
    const paint = (picture: HTMLImageElement, alpha: number, turn: number) => {
      const { naturalWidth: width, naturalHeight: height } = picture;
      // The middle 16:9 of the picture, a little closer, so there is something to drift over.
      const w = Math.min(width, (height * 16) / 9) * 0.8,
        h = (w * 9) / 16;
      const x = (width - w) / 2 + Math.sin(now / 7 + turn) * w * 0.12,
        y = (height - h) / 2 + Math.cos(now / 9 + turn) * h * 0.1;
      first.globalAlpha = alpha;
      first.imageSmoothingQuality = 'high';
      first.drawImage(picture, x, y, w, h, 0, 0, small.width, small.height);
    };
    paint(base, 1, 0);
    const next = pictures[from + 1];
    if (next && mix > 0) paint(next, mix, 2);
    // Two gentle steps up are smoother than one large one.
    second.drawImage(small, 0, 0, middle.width, middle.height);
    // A part of the new picture at a time: one song melts into the next.
    target.globalAlpha = strength;
    target.drawImage(middle, 0, 0, canvas.width, canvas.height);
  }
  /** A phone has no light around its video, and a video in the whole window covers the page. */
  const seen = () =>
    canvas.getClientRects().length > 0 &&
    !document.fullscreenElement?.matches('.audio-stage') &&
    !document.querySelector(
      halo ? '.audio-stage.fullscreen' : '.theater-mode, .audio-stage.fullscreen',
    );
  let drawn = false;
  // Without movement only a new picture or a new part of the song is drawn.
  const part = $derived(Math.round(share * 100));
  $effect(() => {
    void pictures;
    void part;
    untrack(() => {
      if (playing && drawn && !motionStopped()) return;
      draw(1);
      drawn = pictures.some(Boolean);
    });
  });
  $effect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      if (!document.hidden && !motionStopped() && seen()) draw(0.12);
    }, 90);
    return () => clearInterval(timer);
  });
</script>

<div class={['ambience', { halo }]} aria-hidden="true">
  <canvas width="64" height="36" bind:this={canvas}></canvas>
</div>

<style>
  .ambience {
    position: fixed;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
    mask-image: linear-gradient(#000, #000b 60%, #0006);
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    /* Dark enough for muted text on it, also when the picture is white. */
    filter: saturate(1.6) brightness(0.24);
  }
  /* Light from the edges of the video. It lies behind the video, never on it. */
  .halo {
    display: none;
  }
  @supports (mask-composite: intersect) {
    .halo {
      --spread: clamp(56px, 7vw, 160px);
      /* It thins out all the way, so no edge shows and the words above and below stay readable. */
      --fade:
        transparent, #0000000a calc(0.45 * var(--spread)), #0000000f calc(0.68 * var(--spread)),
        #00000040 calc(0.85 * var(--spread)), #0009 var(--spread), #000 calc(1.6 * var(--spread));
      /* Beside the video there are no words, so the light reaches further there. */
      --side:
        transparent, #0000000a calc(0.15 * var(--spread)), #0004 calc(0.55 * var(--spread)),
        #0009 calc(0.85 * var(--spread)), #000c var(--spread), #000 calc(1.6 * var(--spread));
      display: block;
      position: absolute;
      inset: calc(-1 * var(--spread)) calc(-1 * var(--spread)) auto;
      overflow: visible;
      mask-image:
        linear-gradient(90deg, var(--side)), linear-gradient(-90deg, var(--side)),
        linear-gradient(var(--fade)), linear-gradient(0deg, var(--fade));
      mask-composite: intersect;
    }
    /* On a TV the next songs stand beside it. */
    :global(.tv-mode) .halo {
      --side: var(--fade);
    }
    /* As high as a 16:9 video and the light on both sides of it. */
    .halo::before {
      display: block;
      padding-bottom: calc((100% - 2 * var(--spread)) * 9 / 16 + 2 * var(--spread));
      content: '';
    }
    .halo canvas {
      position: absolute;
      inset: 0;
      filter: saturate(1.7) brightness(0.8);
    }
    /* In theater mode it fills what the video leaves of the window, instead of black. */
    :global(.theater-mode) .halo.halo {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 100;
      overflow: hidden;
      background: black;
      mask-image: none;
    }
    :global(.theater-mode) .halo.halo canvas {
      filter: saturate(1.6) brightness(0.4);
    }
    :global(.theater-mode) .halo + :global(.audio-stage) {
      --stage: transparent;
    }
  }
</style>
