<script lang="ts">
  import Icon from './Icon.svelte';
  let {
    active,
    roomCode,
    guildId,
    onMusic,
    onRooms,
    onSets,
  }: {
    /** Left out on a page that is not in the menu. */
    active?: 'music' | 'rooms' | 'sets' | 'concerts' | 'admin' | 'games';
    roomCode?: string;
    guildId?: string;
    onMusic?: (event: MouseEvent) => void;
    onRooms?: () => void;
    onSets?: () => void;
  } = $props();
  const roomLink = $derived(roomCode ? `/?room=${encodeURIComponent(roomCode)}` : '/');
  /** Before the page's code has arrived the browser opens the list itself. */
  const here = (open: () => void) => (event: MouseEvent) => {
    event.preventDefault();
    open();
  };
  const serverQuery = $derived(guildId ? `?guildId=${encodeURIComponent(guildId)}` : '');
</script>

<nav class="site-navigation" aria-label="Main navigation">
  <a
    class={['nav-link', { active: active === 'music' }]}
    aria-current={active === 'music' ? 'page' : undefined}
    href={roomLink}
    onclick={onMusic}
  >
    <Icon name="headphones" size={18} />Music
  </a>
  {#if onRooms}
    <form action="/">
      <button
        name="view"
        value="rooms"
        class={['nav-link', { active: active === 'rooms' }]}
        aria-current={active === 'rooms' ? 'page' : undefined}
        aria-pressed={active === 'rooms'}
        onclick={here(onRooms)}
      >
        <Icon name="users" size={18} />Open rooms
      </button>
    </form>
  {:else}
    <a class="nav-link" href="/?view=rooms"><Icon name="users" size={18} />Open rooms</a>
  {/if}
  {#if onSets}
    <form action="/">
      <button
        name="view"
        value="sets"
        class={['nav-link', { active: active === 'sets' }]}
        aria-current={active === 'sets' ? 'page' : undefined}
        aria-pressed={active === 'sets'}
        onclick={here(onSets)}
      >
        <Icon name="play" size={18} />Sets
      </button>
    </form>
  {:else}
    <a class="nav-link" href="/?view=sets"><Icon name="play" size={18} />Sets</a>
  {/if}
  <a
    class={['nav-link', { active: active === 'concerts' }]}
    aria-current={active === 'concerts' ? 'page' : undefined}
    href={`/discord${serverQuery}`}
  >
    <Icon name="music" size={18} />Concerts
  </a>
  <a
    class={['nav-link', { active: active === 'admin' }]}
    aria-current={active === 'admin' ? 'page' : undefined}
    href={`/admin${serverQuery}`}
    data-sveltekit-reload
  >
    <Icon name="sliders" size={18} />DJ tools
  </a>
  <a
    class={['nav-link', { active: active === 'games' }]}
    aria-current={active === 'games' ? 'page' : undefined}
    href={roomCode ? `/games?room=${encodeURIComponent(roomCode)}` : '/games'}
  >
    <Icon name="game" size={18} />Games
  </a>
</nav>

<style>
  form {
    display: contents;
  }
  .site-navigation {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }
  .nav-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: auto;
    margin: 0;
    gap: 8px;
    min-height: 44px;
    padding: 10px 12px;
    border: 0;
    border-bottom: 2px solid transparent;
    border-radius: 8px 8px 0 0;
    color: var(--muted);
    background: transparent;
    font-size: clamp(13px, 0.52vw, 18px);
    font-weight: 600;
    line-height: 1.5;
    text-decoration: none;
    white-space: nowrap;
  }
  @media (hover: hover) and (pointer: fine) {
    .nav-link:hover {
      color: var(--text);
      background: var(--surface-raised);
    }
  }
  .nav-link:focus-visible {
    transition: none;
  }
  .nav-link:active {
    background: var(--surface-hover);
  }
  .nav-link.active {
    color: var(--text);
    border-bottom-color: var(--red);
  }
  @media (max-width: 800px) {
    .site-navigation {
      width: 100%;
      justify-content: space-between;
      order: 3;
    }
    .nav-link {
      font-size: 12px;
      padding: 10px 5px;
      gap: 0;
      min-width: 0;
    }
    .nav-link :global(svg) {
      display: none;
    }
  }
  @media (max-width: 440px) {
    .site-navigation {
      gap: 0;
    }
    .nav-link {
      padding-inline: 2px;
    }
  }
  /* The narrowest phones keep one row by using some of the space at the sides. */
  @media (max-width: 350px) {
    .site-navigation {
      width: calc(100% + 20px);
      margin-inline: -10px;
    }
  }
  @media (min-width: 2400px) {
    .nav-link {
      min-height: 52px;
      padding-inline: 16px;
    }
  }
</style>
