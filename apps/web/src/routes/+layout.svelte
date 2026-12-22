<script lang="ts">
  import AppTheme from '#lib/ui/AppTheme.svelte';
  import { onMount, type Snippet } from 'svelte';
  import { page } from '$app/state';
  import { initializeErrorReporting } from '../../../../lib/error-reporting.ts';
  import { browserStorage } from '../../../../lib/browser-storage.ts';
  import { motionEnabled, motionKey } from '#lib/ui/motion.ts';
  let { children }: { children: Snippet } = $props();
  onMount(() => {
    void initializeErrorReporting(import.meta.env.VITE_SENTRY_DSN, 'v3');
    const apply = () => {
      document.documentElement.dataset.motion = motionEnabled(browserStorage.get(motionKey))
        ? 'on'
        : 'off';
    };
    apply();
    return browserStorage.subscribe(motionKey, apply);
  });
</script>

<svelte:head>
  <meta property="og:site_name" content="Afterparty" />
  <meta property="og:type" content="website" />
  <meta property="og:image" content={`${page.url.origin}/afterparty-share.png`} />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="Afterparty. Good music needs good company." />
  <meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<AppTheme />
{@render children()}

<style>
  :global(html[data-motion='off'] *),
  :global(html[data-motion='off'] *::before),
  :global(html[data-motion='off'] *::after) {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }
  @media (prefers-reduced-motion: reduce) {
    :global(*),
    :global(*::before),
    :global(*::after) {
      animation: none !important;
      transition: none !important;
      scroll-behavior: auto !important;
    }
  }
</style>
