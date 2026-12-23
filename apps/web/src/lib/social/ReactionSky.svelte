<script lang="ts">
  import { onMount } from 'svelte';
  import { createReactionWindow } from '../../../../../lib/social-reactions.ts';
  import type { LiveReaction } from '../../../../../services/core/src/social-protocol.ts';
  /**
   * Everybody's reactions, rising around the video. YouTube allows nothing in front of its
   * player, so they pass behind it: in the space beside it, or under it and out over its top.
   */
  let {
    subscribe,
  }: { subscribe?: ((listener: (reaction: LiveReaction) => void) => () => void) | undefined } =
    $props();
  type Path = {
    left: number;
    from: number;
    hide: number;
    back: number;
    to: number;
    through: boolean;
  };
  let floating = $state<LiveReaction[]>([]);
  let light = $state<{ id: string; left: number; top: number }>();
  let sky: HTMLElement;
  const received = createReactionWindow(() => performance.now());
  const paths = new Map<string, Path>();
  const rising = $derived(
    floating.flatMap(({ id, emoji }) => {
      const path = paths.get(id);
      return path ? [{ id, emoji, path }] : [];
    }),
  );
  function pathOf(id: string): Path {
    const across = ((parseInt(id.slice(0, 4), 16) || 0) % 101) / 100,
      lane = (parseInt(id.slice(4, 8), 16) || 0) % 5;
    const size = parseFloat(getComputedStyle(sky).fontSize) * 1.3;
    const video = document.querySelector('.audio-stage, .concert-art')?.getBoundingClientRect();
    const box = video ?? {
      left: 0,
      right: innerWidth,
      top: innerHeight / 3,
      bottom: innerHeight / 3,
    };
    // Beside the video there is the margin of the page, and what is free up to the next panel.
    const panel = [...document.querySelectorAll('.room-side, .concert-workspace')]
      .map((node) => node.getBoundingClientRect())
      .find((rect) => rect.width > 0 && rect.left >= box.right);
    const sides = [
      [0, box.left],
      [box.right, panel?.left ?? innerWidth],
    ].filter(([start, end]) => end! - start! >= size * 0.8) as [number, number][];
    const from = Math.max(box.bottom + size, Math.min(innerHeight - size, box.bottom + 5 * size));
    const side = lane < 3 ? sides[lane % Math.max(1, sides.length)] : undefined;
    const [start, end] = side ?? [Math.max(0, box.left), Math.min(innerWidth, box.right)];
    return {
      left: start + 2 + across * Math.max(0, end - start - size - 4),
      from,
      hide: box.bottom - from,
      back: box.top - from,
      to: side ? Math.max(0, box.top - size) - from : Math.max(-size, box.top - 2.6 * size) - from,
      through: !side,
    };
  }
  export function show(reaction: LiveReaction) {
    if (!paths.has(reaction.id)) {
      const path = pathOf(reaction.id);
      paths.set(reaction.id, path);
      light = { id: reaction.id, left: path.left, top: path.from };
    }
    settle([reaction]);
  }
  function settle(added: LiveReaction[]) {
    floating = received.merge(floating, added);
    for (const id of paths.keys())
      if (!floating.some((reaction) => reaction.id === id)) paths.delete(id);
  }
  onMount(() => {
    const stop = subscribe?.(show);
    const timer = setInterval(() => {
      if (floating.length) settle([]);
    }, 1000);
    return () => {
      stop?.();
      clearInterval(timer);
    };
  });
</script>

<div class="reaction-sky" aria-hidden="true" bind:this={sky}>
  {#if light}{#key light.id}<i style:left={`${light.left}px`} style:top={`${light.top}px`}
      ></i>{/key}{/if}
  {#each rising as { id, emoji, path } (id)}<span
      class={{ through: path.through }}
      style:left={`${path.left}px`}
      style:top={`${path.from}px`}
      style:--hide={`${path.hide}px`}
      style:--back={`${path.back}px`}
      style:--to={`${path.to}px`}
    >
      {emoji}
    </span>{/each}
</div>

<style>
  .reaction-sky {
    position: fixed;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
    font-size: max(30px, 6 * var(--u, 0px));
  }
  span {
    position: absolute;
    line-height: 1;
    animation: beside 3.6s ease-out both;
  }
  .through {
    animation-name: through;
    animation-timing-function: linear;
  }
  /* A soft light where it started, so the room feels every press. */
  i {
    position: absolute;
    width: 70vmax;
    height: 70vmax;
    margin: -35vmax;
    border-radius: 50%;
    background: radial-gradient(#ff5a6c2b, transparent 65%);
    opacity: 0;
    animation: light 1.1s ease-out;
  }
  @keyframes beside {
    0% {
      transform: scale(0.5);
      opacity: 0;
    }
    8% {
      transform: translateY(calc(var(--to) * 0.05)) scale(1.2);
      opacity: 1;
    }
    30% {
      transform: translate(5px, calc(var(--to) * 0.36)) rotate(7deg);
    }
    60% {
      transform: translate(-5px, calc(var(--to) * 0.7)) rotate(-7deg);
      opacity: 1;
    }
    100% {
      transform: translateY(var(--to));
      opacity: 0;
    }
  }
  /* In at the lower edge of the video, and out again over the upper one. */
  @keyframes through {
    0% {
      transform: scale(0.5);
      opacity: 0;
    }
    10% {
      transform: translateY(calc(var(--hide) * 0.15)) scale(1.2);
      opacity: 1;
    }
    46% {
      transform: translateY(calc(var(--hide) - 1.4em));
      opacity: 1;
    }
    47% {
      transform: translateY(var(--back));
      opacity: 1;
    }
    78% {
      opacity: 1;
    }
    100% {
      transform: translateY(var(--to));
      opacity: 0;
    }
  }
  @keyframes light {
    20% {
      opacity: 1;
    }
  }
  /* Animations are off for the whole page then. The reaction stands still for a moment. */
  @media (prefers-reduced-motion: reduce) {
    span {
      transform: translateY(calc(var(--hide) * 0.4));
    }
  }
  :global(html[data-motion='off']) span {
    transform: translateY(calc(var(--hide) * 0.4));
  }
</style>
