<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { AWAKE, keepAwake } from './screen-awake.ts';
  import {
    enterFullscreen,
    fullscreenElement,
    leaveFullscreen,
  } from '../../../../../lib/fullscreen.ts';
  let {
    active,
    resting,
    onToggle,
    onVideoOnly,
  }: {
    active: boolean;
    /** Nothing plays, so no video keeps the screen on. */
    resting: boolean;
    onToggle: () => void;
    /** Fills the screen with only the video. Absent while nothing plays. */
    onVideoOnly?: (() => void) | undefined;
  } = $props();
  let fullscreen = $state(false);
  let refused = $state(false);
  let gone = false;

  // On a TV the buttons and the pointer leave the picture until somebody needs them again.
  $effect(() => {
    if (!active || !fullscreen) return;
    const root = document.documentElement;
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      delete root.dataset.tvIdle;
      clearTimeout(timer);
      timer = setTimeout(() => (root.dataset.tvIdle = ''), 5_000);
    };
    const events = ['pointermove', 'pointerdown', 'keydown'] as const;
    events.forEach((event) => document.addEventListener(event, wake, { passive: true }));
    wake();
    return () => {
      clearTimeout(timer);
      delete root.dataset.tvIdle;
      events.forEach((event) => document.removeEventListener(event, wake));
    };
  });

  // People still choose the first song, or come back from a break. An evening that is over ends dark.
  const awake = $derived(active && resting);
  $effect(() => {
    if (awake) return keepAwake(AWAKE.television);
  });

  // The Back button closes TV mode without the button here.
  let filled = false;
  $effect(() => {
    if (active) filled = true;
    else if (filled) {
      filled = false;
      void leaveFullscreen(document.documentElement);
    }
  });

  async function fill() {
    const entered = await enterFullscreen(document.documentElement);
    // The answer can arrive after TV mode or the room was left.
    if (gone || !active) await leaveFullscreen(document.documentElement);
    return entered;
  }
  function toggle() {
    refused = false;
    const entering = !active;
    onToggle();
    // A browser that refuses full screen, such as on some phones, still gets the TV layout.
    if (entering) void fill();
  }
  onMount(() => {
    const changed = () => (fullscreen = fullscreenElement(document) !== null);
    changed();
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('webkitfullscreenchange', changed);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('webkitfullscreenchange', changed);
      gone = true;
      // Leaving the room ends the TV view it filled the screen with.
      void leaveFullscreen(document.documentElement);
    };
  });
</script>

{#if active && !fullscreen}
  <span class="refused" role="status">
    {refused ? 'Full screen is not available in this browser.' : ''}
  </span>
  {#if !refused}
    <button class="button secondary" onclick={async () => (refused = !(await fill()))}>
      Full screen
    </button>
  {/if}
{/if}
{#if active && onVideoOnly}
  <button class="button secondary" onclick={onVideoOnly}>Video only</button>
{/if}
<button
  class={['button secondary', { 'phone-icon': !active }]}
  aria-pressed={active}
  title={active ? undefined : 'Full screen with the video, a QR code and the next songs'}
  onclick={toggle}
>
  {#if !active}<Icon name="tv" size={16} />{/if}<span class={{ 'phone-hidden': !active }}>
    {active ? 'Exit TV mode' : 'TV mode'}
  </span>
</button>

<style>
  .refused {
    align-self: center;
    color: var(--muted);
  }
  .refused:empty {
    display: none;
  }
</style>
