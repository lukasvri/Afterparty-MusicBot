<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { browserStorage } from '../../../../../lib/browser-storage.ts';
  import Icon from './Icon.svelte';
  let { active = $bindable(false), controls }: { active?: boolean; controls: string } = $props();
  const key = 'afterparty-theater';
  let button: HTMLButtonElement;
  onMount(() => {
    const read = () => (active = browserStorage.get(key) === 'on');
    read();
    return browserStorage.subscribe(key, read);
  });
  $effect(() => {
    if (!active) return;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    const scroll = { left: window.scrollX, top: window.scrollY };
    root.style.overflow = 'hidden';
    const surface = () =>
      document.getElementById(controls)?.querySelector('.audio-stage, .concert-art');
    const keepFocus = (event: FocusEvent) => {
      if (event.target !== button && !surface()?.contains(event.target as Node))
        button?.focus({ preventScroll: true });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.fullscreenElement) return;
      event.preventDefault();
      browserStorage.set(key, 'off');
    };
    document.addEventListener('focusin', keepFocus);
    document.addEventListener('keydown', escape);
    button?.focus({ preventScroll: true });
    return () => {
      root.style.overflow = previousOverflow;
      document.removeEventListener('focusin', keepFocus);
      document.removeEventListener('keydown', escape);
      window.scrollTo(scroll);
    };
  });
</script>

<button
  class={['button secondary', { expanded: active, 'phone-icon': !active }]}
  bind:this={button}
  aria-pressed={active}
  title={active ? 'Exit theater mode' : undefined}
  aria-controls={controls}
  onclick={async (event) => {
    const button = event.currentTarget;
    const enable = !active;
    browserStorage.set(key, enable ? 'on' : 'off');
    await tick();
    button.focus({ preventScroll: true });
  }}
>
  <Icon name="theater" size={active ? 22 : 16} /><span class={active ? 'sr-only' : 'phone-hidden'}>
    {active ? 'Exit theater mode' : 'Theater mode'}
  </span>
</button>

<style>
  /* Small, so that it has room beside the video. See `--theater-exit` in AppTheme. */
  button.button.expanded {
    position: fixed;
    z-index: 102;
    top: calc(4px + env(safe-area-inset-top));
    right: calc(4px + env(safe-area-inset-right));
    display: grid;
    place-content: center;
    width: var(--theater-exit);
    height: var(--theater-exit);
    min-width: 0;
    min-height: 0;
    padding: 0;
    border-color: transparent;
    background: transparent;
    color: #e4e5ec;
  }
  button.button.expanded:hover {
    background: #ffffff1f;
    color: white;
  }
</style>
