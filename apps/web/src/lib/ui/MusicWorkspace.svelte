<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  let {
    active = $bindable<'queue' | 'discover' | 'library'>('queue'),
    search,
    library,
    upNext,
    queueCount = 0,
    searchInputId,
    extra,
    extraActive = $bindable(false),
  }: {
    active?: 'queue' | 'discover' | 'library';
    search: Snippet;
    library: Snippet;
    /** Receives the ways to find music, to place where the queue is empty. */
    upNext: Snippet<[Snippet]>;
    queueCount?: number;
    searchInputId: string;
    /** A phone tab for what stands beside the music on a wide screen. The page shows it. */
    extra?: { label: string; controls: string };
    extraActive?: boolean;
  } = $props();
  const id = $props.id();
  let libraryOpened = $state(false);
  let workspace: HTMLElement;
  $effect(() => {
    if (active === 'library') libraryOpened = true;
  });
  const scrollPositions: Record<typeof active, number> = { queue: 0, discover: 0, library: 0 };
  async function select(value: typeof active) {
    const scroller = workspace.parentElement;
    if (scroller) scrollPositions[active] = scroller.scrollTop;
    active = value;
    extraActive = false;
    await tick();
    if (scroller) scroller.scrollTop = scrollPositions[value];
    if (value === 'discover') document.getElementById(searchInputId)?.focus();
    else
      workspace
        .querySelector<HTMLElement>(`[data-panel="${value}"]`)
        ?.focus({ preventScroll: true });
  }
  async function selectExtra() {
    extraActive = true;
    await tick();
    if (extra) document.getElementById(extra.controls)?.focus({ preventScroll: true });
  }
  async function browseFestivals() {
    await select('library');
    const show = () => {
      const title = workspace.querySelector<HTMLElement>('#festival-title');
      title?.scrollIntoView({ block: 'start' });
      title?.focus({ preventScroll: true });
      return Boolean(title);
    };
    if (show()) return;
    // The library loads when it is first opened.
    const loading = new MutationObserver(() => {
      if (active !== 'library' || show()) loading.disconnect();
    });
    loading.observe(workspace, { childList: true, subtree: true });
  }
</script>

{#snippet festivals()}
  <button class="shortcut" onclick={() => void browseFestivals()}>
    <Icon name="headphones" />
    <span>
      Browse festival sets<small>Full concerts from Tomorrowland, Ultra, EDC and more</small>
    </span>
    <Icon name="arrow" size={18} />
  </button>
{/snippet}
{#snippet starters()}
  <div class="starters">
    <button class="shortcut" onclick={() => void select('discover')}>
      <Icon name="search" />
      <span>Find a song<small>Search by title or artist</small></span>
      <Icon name="arrow" size={18} />
    </button>
    {@render festivals()}
  </div>
{/snippet}

<div class="music-workspace" bind:this={workspace}>
  <nav class="workspace-nav" aria-label="Music workspace">
    <button
      class={{ chosen: active === 'queue' && !extraActive }}
      id={`${id}-queue-button`}
      aria-pressed={active === 'queue' && !extraActive}
      aria-controls={`${id}-queue`}
      onclick={() => void select('queue')}
    >
      {#if extra}<Icon name="music" />{/if}Queue <span class="count">{queueCount}</span>
    </button>
    <button
      class={{ chosen: active === 'discover' && !extraActive }}
      id={`${id}-search-button`}
      aria-pressed={active === 'discover' && !extraActive}
      aria-controls={`${id}-search`}
      onclick={() => void select('discover')}
    >
      {#if extra}<Icon name="search" />{/if}Search
    </button>
    <button
      class={{ chosen: active === 'library' && !extraActive }}
      id={`${id}-library-button`}
      aria-pressed={active === 'library' && !extraActive}
      aria-controls={`${id}-library`}
      onclick={() => void select('library')}
    >
      {#if extra}<Icon name="headphones" />{/if}<span>
        Library <span class="long-name">& playlists</span>
      </span>
    </button>
    {#if extra}
      <button
        class={['extra', { chosen: extraActive }]}
        aria-pressed={extraActive}
        aria-controls={extra.controls}
        onclick={() => void selectExtra()}
      >
        <Icon name="users" />{extra.label}
      </button>
    {/if}
  </nav>
  <section
    id={`${id}-queue`}
    class="workspace-panel"
    data-panel="queue"
    tabindex="-1"
    aria-labelledby={`${id}-queue-button`}
    hidden={active !== 'queue'}
    inert={active !== 'queue'}
  >
    {@render upNext(starters)}
  </section>
  <section
    id={`${id}-search`}
    class="workspace-panel workspace-search"
    data-panel="discover"
    tabindex="-1"
    aria-labelledby={`${id}-search-button`}
    hidden={active !== 'discover'}
    inert={active !== 'discover'}
  >
    {@render search()}
    {@render festivals()}
  </section>
  <section
    id={`${id}-library`}
    class="workspace-panel"
    data-panel="library"
    tabindex="-1"
    aria-labelledby={`${id}-library-button`}
    hidden={active !== 'library'}
    inert={active !== 'library'}
  >
    {#if libraryOpened}{@render library()}{/if}
  </section>
</div>

<style>
  .music-workspace {
    min-width: 0;
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    background: #111113;
    overflow: clip;
  }
  .workspace-nav {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.2fr);
    align-items: stretch;
    position: sticky;
    top: 0;
    z-index: 4;
    padding: 6px;
    gap: 4px;
    background: #111113;
    border-bottom: 1px solid var(--line);
  }
  .workspace-nav button {
    min-height: 48px;
    padding: 10px 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--muted);
    font-size: 13px;
    font-weight: 650;
    border-radius: 8px;
  }
  .workspace-nav button:hover {
    background: #1b1b20;
    color: var(--text);
  }
  .workspace-nav button.chosen {
    background: #222227;
    color: var(--text);
    border-bottom-color: var(--red);
  }
  /* Only the phone layout of the page that asked for the extra tab shows these. */
  .workspace-nav button > :global(svg),
  .workspace-nav .extra {
    display: none;
  }
  .count {
    padding: 2px 6px;
    border-radius: 4px;
    background: #08080a;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .workspace-panel {
    min-width: 0;
    min-height: 340px;
    scroll-margin-top: 80px;
  }
  [hidden] {
    display: none !important;
  }
  .workspace-panel:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: -3px;
  }
  .workspace-panel :global(#festival-title) {
    outline: 0;
    scroll-margin-top: 80px;
  }
  .workspace-panel :global(.queue-panel) {
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  .workspace-search :global(.discovery),
  .workspace-search :global(.concert-search) {
    border: 0;
    border-radius: 0;
    margin: 0;
    padding: 18px;
    background: transparent;
  }
  .starters {
    display: grid;
    gap: 10px;
    width: 100%;
  }
  .workspace-search > .shortcut {
    width: calc(100% - 36px);
    margin: 0 18px 18px;
  }
  .shortcut {
    display: flex;
    align-items: center;
    gap: 14px;
    width: 100%;
    padding: 14px 16px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    font-size: 14px;
    font-weight: 600;
    text-align: left;
  }
  .shortcut:hover {
    border-color: #6b4651;
    background: #281b22;
  }
  .shortcut > :global(svg:first-child) {
    color: var(--red);
  }
  .shortcut > :global(svg) {
    flex: 0 0 auto;
  }
  .shortcut span {
    flex: 1;
    min-width: 0;
  }
  .shortcut small {
    display: block;
    margin-top: 3px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 400;
  }
  .workspace-search :global(.section-heading) {
    display: none;
  }
  .workspace-search :global(.search-results),
  .workspace-panel :global(.queue-list),
  .workspace-panel :global(.music-library ol),
  .workspace-panel :global(.music-library ul) {
    max-height: none;
    overflow: visible;
  }
  .workspace-panel[data-panel='library'] {
    padding: 0;
  }
  @media (max-width: 600px) {
    .workspace-nav button {
      font-size: 12px;
    }
  }
</style>
