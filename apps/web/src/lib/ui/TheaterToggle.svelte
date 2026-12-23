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
  /* It looks like one of YouTube's own buttons. Its place is `--exit-left` in AppTheme. */
  button.button.expanded {
    position: fixed;
    z-index: 102;
    top: var(--exit-top);
    left: var(--exit-left);
    display: grid;
    place-content: center;
    width: var(--exit-size);
    height: var(--exit-size);
    min-width: 0;
    min-height: 0;
    padding: 0;
    border-color: transparent;
    background: transparent;
    color: white;
    filter: drop-shadow(0 0 3px #000c);
    animation: rest 0.6s 4s both;
  }
  button.button.expanded:is(:hover, :focus-visible) {
    background: #ffffff1f;
    animation: none;
  }
  /* YouTube's buttons leave after a while. This one stays, but does not draw the eye. */
  @keyframes rest {
    to {
      opacity: 0.4;
    }
  }
</style>
