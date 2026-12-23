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
      const target = event.target as Element;
      if (target === button || surface()?.contains(target) || target.closest?.('.reaction-bar'))
        return;
      // The rest of the page is hidden, so the keyboard goes round between our buttons.
      const reactions =
        event.relatedTarget === button &&
        document.querySelector<HTMLButtonElement>('.reaction-bar > .toggle');
      (reactions || button)?.focus({ preventScroll: true });
    };
    const escape = (event: KeyboardEvent) => {
      // Full screen ends first, and the theater after it.
      if (event.key !== 'Escape' || document.fullscreenElement) return;
      if (document.querySelector('.fullscreen-fallback')) return;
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
  class={['button secondary on-video', { expanded: active, 'phone-icon': !active }]}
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
  /* Its place is `--exit-left` in AppTheme, and its look `.on-video`. */
  .expanded {
    position: fixed;
    z-index: 102;
    top: var(--exit-top);
    left: var(--exit-left);
  }
</style>
