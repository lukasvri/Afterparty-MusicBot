<script lang="ts">
  import { onMount } from 'svelte';
  import {
    enterFullscreen,
    fullscreenElement,
    leaveFullscreen,
  } from '../../../../../lib/fullscreen.ts';
  let {
    active,
    onToggle,
    onVideoOnly,
  }: {
    active: boolean;
    onToggle: () => void;
    /** Fills the screen with only the video. Absent while nothing plays. */
    onVideoOnly?: (() => void) | undefined;
  } = $props();
  let fullscreen = $state(false);

  function toggle() {
    // A browser that refuses full screen, such as on some phones, still gets the TV layout.
    if (active) void leaveFullscreen(document.documentElement);
    else void enterFullscreen(document.documentElement);
    onToggle();
  }
  onMount(() => {
    const changed = () => (fullscreen = fullscreenElement(document) !== null);
    changed();
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('webkitfullscreenchange', changed);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('webkitfullscreenchange', changed);
      // Leaving the room ends the TV view it filled the screen with.
      void leaveFullscreen(document.documentElement);
    };
  });
</script>

{#if active && !fullscreen}
  <button class="button secondary" onclick={() => void enterFullscreen(document.documentElement)}>
    Full screen
  </button>
{/if}
{#if active && onVideoOnly}
  <button class="button secondary" onclick={onVideoOnly}>Video only</button>
{/if}
<button
  class="button secondary"
  aria-pressed={active}
  title={active ? undefined : 'Full screen with the video, a QR code and the next songs'}
  onclick={toggle}
>
  {active ? 'Exit TV mode' : 'TV mode'}
</button>
