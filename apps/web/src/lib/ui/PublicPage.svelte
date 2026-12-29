<script lang="ts">
  import type { Snippet } from 'svelte';
  import AppFooter from './AppFooter.svelte';
  import AppHeader from './AppHeader.svelte';
  import PageToolbar from './PageToolbar.svelte';
  /** A page to read, with the header, the title and the footer of every other page. */
  let { title, children }: { title: string; children: Snippet } = $props();
</script>

<svelte:head>
  <title>{title} · Afterparty</title>
</svelte:head>

<a class="skip-link" href="#content">Skip to content</a>
<div class="app-page">
  <AppHeader />
  <main class="app-main" id="content">
    <PageToolbar {title} />
    <div class="body">{@render children()}</div>
  </main>
  <AppFooter />
</div>

<style>
  .body {
    width: min(880px, 100%);
    min-width: 0;
    font-size: 16px;
    line-height: 1.75;
    overflow-wrap: anywhere;
    padding: clamp(24px, 4vw, 52px);
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    background: var(--surface);
    color: var(--muted);
  }
  .body :global(p) {
    margin: 0 0 18px;
    max-width: 65ch;
    overflow-wrap: anywhere;
  }
  .body :global(h2) {
    margin: 36px 0 14px;
    color: var(--text);
    font-size: clamp(23px, 2vw, 29px);
    letter-spacing: -0.035em;
    line-height: 1.3;
  }
  .body :global(h2:first-child) {
    margin-top: 0;
  }
  .body :global(h3) {
    color: var(--text);
    font-size: 19px;
    line-height: 1.4;
    margin: 28px 0 12px;
  }
  .body :global(strong) {
    color: var(--text);
    font-weight: 650;
  }
  .body :global(a) {
    color: var(--text-soft);
    text-decoration: underline;
    text-decoration-color: var(--tint-line);
    text-underline-offset: 4px;
  }
  @media (hover: hover) and (pointer: fine) {
    .body :global(a:hover) {
      color: var(--red-bright);
    }
  }
  .body :global(code) {
    color: var(--text);
    padding: 3px 7px;
    border: 1px solid var(--line);
    border-radius: var(--radius-small);
    background: var(--surface);
    font-size: 0.9em;
    overflow-wrap: anywhere;
  }
  .body :global(ul),
  .body :global(ol) {
    padding-left: 22px;
    margin: 16px 0 24px;
  }
  .body :global(li) {
    padding-left: 4px;
    margin: 10px 0;
    max-width: 65ch;
  }
  .body :global(.service-action) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 50px;
    padding: 12px 22px;
    background: var(--red);
    border-radius: var(--control-radius);
    text-decoration: none;
    color: var(--on-red);
    font-weight: 700;
  }
  .body :global(.service-date) {
    font-size: 13px;
    color: var(--muted);
  }
  @media (max-width: 600px) {
    .body {
      padding: 24px 20px;
    }
  }
</style>
