<script lang="ts" module>
  export type WorkspaceTab = 'queue' | 'discover' | 'library' | 'room';
</script>

<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  let {
    active = $bindable<WorkspaceTab>('queue'),
    search,
    library,
    upNext,
    queueCount = 0,
    searchInputId,
    settings,
    settingsLabel,
    settingsTop,
  }: {
    active?: WorkspaceTab;
    search: Snippet;
    library: Snippet;
    /** Receives the ways to find music, to place where the queue is empty. */
    upNext: Snippet<[Snippet]>;
    queueCount?: number;
    searchInputId: string;
    /** The room or the concert itself: its rules, its moments and this device. */
    settings: Snippet;
    settingsLabel: string;
    /** What a press on that tab moves to, where the page shows more there than the panel. */
    settingsTop?: string | undefined;
  } = $props();
  const id = $props.id();
  let libraryOpened = $state(false);
  let workspace: HTMLElement;
  $effect(() => {
    if (active === 'library') libraryOpened = true;
  });
  const scrollPositions: Record<typeof active, number> = {
    queue: 0,
    discover: 0,
    library: 0,
    room: 0,
  };
  /** A wide screen scrolls the part under the tabs. A phone scrolls everything around them. */
  function scrollerOf(tab: typeof active) {
    const panel = workspace.querySelector<HTMLElement>(`[data-panel="${tab}"]`);
    return panel && getComputedStyle(panel).overflowY === 'auto' ? panel : workspace.parentElement;
  }
  async function select(value: typeof active) {
    const before = scrollerOf(active);
    if (before) scrollPositions[active] = before.scrollTop;
    active = value;
    await tick();
    const scroller = scrollerOf(value);
    if (scroller) scroller.scrollTop = scrollPositions[value];
    if (value === 'discover') document.getElementById(searchInputId)?.focus();
    else {
      const top = value === 'room' && settingsTop ? `#${settingsTop}` : '';
      (top
        ? document.querySelector<HTMLElement>(top)
        : workspace.querySelector<HTMLElement>(`[data-panel="${value}"]`)
      )?.focus({ preventScroll: true });
    }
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
      class={{ chosen: active === 'queue' }}
      id={`${id}-queue-button`}
      aria-pressed={active === 'queue'}
      aria-controls={`${id}-queue`}
      onclick={() => void select('queue')}
    >
      <Icon name="music" />Queue <span class="count">{queueCount}</span>
    </button>
    <button
      class={{ chosen: active === 'discover' }}
      id={`${id}-search-button`}
      aria-pressed={active === 'discover'}
      aria-controls={`${id}-search`}
      onclick={() => void select('discover')}
    >
      <Icon name="search" />Search
    </button>
    <button
      class={{ chosen: active === 'library' }}
      id={`${id}-library-button`}
      aria-pressed={active === 'library'}
      aria-controls={`${id}-library`}
      onclick={() => void select('library')}
    >
      <Icon name="headphones" /><span>
        Library <span class="long-name">& playlists</span>
      </span>
    </button>
    <button
      class={{ chosen: active === 'room' }}
      id={`${id}-room-button`}
      aria-pressed={active === 'room'}
      aria-controls={`${id}-room`}
      onclick={() => void select('room')}
    >
      <Icon name="sliders" />{settingsLabel}
    </button>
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
  <section
    id={`${id}-room`}
    class="workspace-panel workspace-settings"
    data-panel="room"
    tabindex="-1"
    aria-labelledby={`${id}-room-button`}
    hidden={active !== 'room'}
    inert={active !== 'room'}
  >
    {@render settings()}
  </section>
</div>

<style>
  .music-workspace {
    min-width: 0;
  }
  .workspace-nav {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    align-items: stretch;
    position: sticky;
    top: 0;
    z-index: 4;
    padding: 6px;
    gap: 2px;
    border-radius: var(--panel-radius) var(--panel-radius) 0 0;
    background: var(--panel-bar, var(--solid));
    border-bottom: 1px solid var(--line);
  }
  .workspace-nav button {
    position: relative;
    min-height: 58px;
    padding: 8px 4px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border: 0;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    font-weight: 650;
    border-radius: var(--control-radius);
  }
  .workspace-nav button:hover {
    background: var(--surface-raised);
    color: var(--text);
  }
  .workspace-nav button.chosen {
    background: var(--surface-hover);
    color: var(--text);
  }
  .workspace-nav button.chosen > :global(svg) {
    color: var(--red);
  }
  .count {
    position: absolute;
    top: 5px;
    left: calc(50% + 9px);
    min-width: 18px;
    padding: 1px 5px;
    border-radius: var(--control-radius);
    background: var(--solid-raised);
    color: var(--text);
    font-size: 12px;
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
  }
  .long-name {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .workspace-settings {
    padding: 18px;
  }
  .workspace-settings:not([hidden]) {
    display: grid;
    align-content: start;
    gap: 26px;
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
    border-radius: var(--control-radius);
    background: var(--surface);
    color: var(--text);
    font-size: 14px;
    font-weight: 600;
    text-align: left;
  }
  .shortcut:hover {
    border-color: var(--tint-line);
    background: var(--tint);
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
</style>
