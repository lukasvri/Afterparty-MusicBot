<script lang="ts">
  import { onMount } from 'svelte';
  /**
   * Our buttons on the video leave and come back together with YouTube's. A page is not told about
   * a mouse that moves over a video from another site. So when the mouse has been still for a
   * while, an empty layer lies over the video until it moves or is pressed.
   */
  let {
    playing,
    onWake,
    onPress,
  }: {
    /** While the video stands still YouTube keeps its buttons, and so do we. */
    playing: () => boolean;
    onWake?: () => void;
    /** A press on the layer, which was meant for the video under it. */
    onPress: () => void;
  } = $props();
  const STILL_MS = 3000;
  let idle = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since = 0;
  let patience = STILL_MS;
  function rest() {
    if (!playing()) return void (timer = setTimeout(rest, STILL_MS));
    since = performance.now();
    idle = true;
  }
  function wake() {
    // Somebody who is still moving the mouse is choosing something in the video's own menu.
    patience = idle && performance.now() - since < 300 ? Math.min(patience * 2, 24_000) : STILL_MS;
    if (idle) onWake?.();
    idle = false;
    clearTimeout(timer);
    timer = setTimeout(rest, patience);
  }
  $effect(() => {
    document.documentElement.toggleAttribute('data-video-idle', idle);
  });
  onMount(() => {
    wake();
    return () => {
      clearTimeout(timer);
      document.documentElement.removeAttribute('data-video-idle');
    };
  });
</script>

<svelte:window onpointermove={wake} onkeydown={wake} />

{#if idle}
  <div
    class="layer"
    role="presentation"
    onpointerdown={(event) => {
      if (event.button === 0) onPress();
      wake();
    }}
  ></div>
{/if}

<style>
  .layer {
    position: absolute;
    inset: 0;
    z-index: 1;
    cursor: none;
  }
</style>
