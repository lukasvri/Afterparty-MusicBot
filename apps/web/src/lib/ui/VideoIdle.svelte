<script lang="ts">
  import { onMount } from 'svelte';
  /**
   * Our buttons on the video leave and come back together with YouTube's. A page is not told about
   * a mouse that moves over a video from another site. So when the mouse has been still for a
   * while, an empty layer lies over the video until it moves or is pressed.
   */
  let {
    playing,
    onChange,
    onPress,
  }: {
    /** While the video stands still YouTube keeps its buttons, and so do we. */
    playing: () => boolean;
    /** Whether the buttons have left. */
    onChange?: (idle: boolean) => void;
    /** A press on the layer, which was meant for the video under it. */
    onPress: () => void;
  } = $props();
  const STILL_MS = 3000;
  const LOOK_MS = 500;
  let idle = $state(false);
  /** The layer stays for the whole press, or its end would reach the video as well. */
  let pressed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since = 0;
  let patience = STILL_MS;
  function rest() {
    if (playing()) {
      since = performance.now();
      set(true);
    }
    timer = setTimeout(look, LOOK_MS);
  }
  /** Somebody else may pause the room or start it again. */
  function look() {
    if (idle && !playing()) wake();
    else timer = setTimeout(idle ? look : rest, LOOK_MS);
  }
  function set(value: boolean) {
    if (idle === value) return;
    idle = value;
    onChange?.(value);
  }
  function wake() {
    if (pressed) return;
    // Somebody who is still moving the mouse is choosing something in the video's own menu.
    patience = idle && performance.now() - since < 300 ? Math.min(patience * 2, 24_000) : STILL_MS;
    set(false);
    clearTimeout(timer);
    timer = setTimeout(rest, patience);
  }
  function release() {
    if (!pressed) return;
    pressed = false;
    wake();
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

<svelte:window
  onpointermove={(event) => {
    // Let go outside the window.
    if (pressed && !event.buttons) release();
    else wake();
  }}
  onkeydown={wake}
  onpointerup={release}
  onpointercancel={release}
/>

{#if idle}
  <div
    class="layer"
    role="presentation"
    onpointerdown={(event) => {
      // A finger only brings the buttons back, as it does on the video itself.
      if (event.pointerType !== 'mouse' || event.button !== 0) return wake();
      pressed = true;
      onPress();
    }}
    onmousedown={(event) => {
      // The focus stays on the video. Otherwise its answer would not count as the listener's.
      event.preventDefault();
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
