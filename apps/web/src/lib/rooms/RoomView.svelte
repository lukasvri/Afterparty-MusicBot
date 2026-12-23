<script lang="ts">
  import { onMount, tick as afterRender, type Snippet } from 'svelte';
  import PageToolbar from '#lib/ui/PageToolbar.svelte';
  import TheaterToggle from '#lib/ui/TheaterToggle.svelte';
  import TvModeActions from '#lib/ui/TvModeActions.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import LazyScenery from '#lib/ui/LazyScenery.svelte';
  import MusicWorkspace from '#lib/ui/MusicWorkspace.svelte';
  import ReactionBar from '#lib/social/ReactionBar.svelte';
  import RoomSocial from '#lib/social/RoomSocial.svelte';
  import RoomAudio from './RoomAudio.svelte';
  import RoomQueue from './RoomQueue.svelte';
  import RoomSearch from './RoomSearch.svelte';
  import RoomSettings from './RoomSettings.svelte';
  import RoomSharing from './RoomSharing.svelte';
  import SongProgress from './SongProgress.svelte';
  import type { createRoomClient, RoomClientState } from './room-client.ts';
  import { roomQueueCapacity } from '../../../../../services/core/src/protocol.ts';
  import type { Room } from '../../../../../lib/types.ts';
  let {
    room,
    view,
    client,
    panel = $bindable(),
    theater = $bindable(),
    tv,
    docked,
    importing,
    onAdd,
    onToggleTV,
    onLeave,
    onBack,
    elsewhere,
    problems,
  }: {
    room: Room;
    view: RoomClientState;
    client?: ReturnType<typeof createRoomClient>;
    panel: 'queue' | 'discover' | 'library';
    theater: boolean;
    tv: boolean;
    /** Open rooms is shown, and the room waits behind it. */
    docked: boolean;
    importing: boolean;
    onAdd: (ids: readonly string[]) => Promise<void>;
    onToggleTV: () => void;
    onLeave: () => void;
    onBack: () => void;
    /** The rest of the website. A phone shows it on the Room tab, in place of the page's header. */
    elsewhere: Snippet;
    /** Something went wrong, and what can be done about it. */
    problems: Snippet;
  } = $props();
  const tvLayout = $derived(tv && !docked);
  const PHONE = '(max-width: 900px), (max-width: 960px) and (max-height: 500px)';
  let invitationExpanded = $state(false);
  let invitation = $state({ link: '', error: '' });
  let player = $state<RoomAudio>();
  let tick = $state(0);
  let root: HTMLElement;
  let roomTab = $state(false);
  let typing = $state(false);
  const target = $derived.by(() => {
    void tick;
    void view.room;
    void view.receivedAt;
    void view.connection;
    return client?.playback() ?? { position: 0, playing: false, stale: false, startsIn: 0 };
  });
  onMount(() => {
    const timer = setInterval(() => {
      tick++;
    }, 250);
    return () => clearInterval(timer);
  });
  async function back() {
    onBack();
    await afterRender();
    root.focus({ preventScroll: true });
  }
  async function openSearch() {
    panel = 'discover';
    roomTab = false;
    await afterRender();
    document.getElementById('search')?.focus();
  }
  // On a phone the room itself scrolls beneath the video, and every tab keeps its own place.
  const scrolled: Record<string, number> = {};
  const tab = $derived(roomTab ? 'room' : panel);
  $effect(() => {
    root.scrollTop = scrolled[tab] ?? 0;
  });
  // Only what the on-screen keyboard leaves free is used. Safari moves the page behind its
  // keyboard and says so here; other browsers make the window itself smaller.
  onMount(() => {
    const visible = window.visualViewport;
    let width = 0,
      full = 0;
    const fit = () => {
      if (visible && visible.scale > 1.01) return;
      const height = visible?.height ?? innerHeight;
      if (width !== innerWidth) {
        width = innerWidth;
        full = 0;
      }
      full = Math.max(full, height, innerHeight);
      typing =
        full - height > 120 &&
        Boolean(document.activeElement?.matches('input, textarea, [contenteditable]'));
      root.style.setProperty('--view-height', `${height}px`);
      root.style.setProperty('--view-top', `${visible?.offsetTop ?? 0}px`);
      // Beside the music on a wider screen, the room needs no tab of its own.
      if (!matchMedia(PHONE).matches) roomTab = false;
    };
    fit();
    const targets = [window, ...(visible ? [visible] : [])];
    targets.forEach((target) => target.addEventListener('resize', fit));
    visible?.addEventListener('scroll', fit);
    root.addEventListener('focusin', fit);
    return () => {
      targets.forEach((target) => target.removeEventListener('resize', fit));
      visible?.removeEventListener('scroll', fit);
    };
  });
</script>

{#snippet roomPageActions()}
  <div class="room-actions">
    {#if room.current && !tv && !docked}<TheaterToggle
        bind:active={theater}
        controls="room-player"
      />{/if}
    <TvModeActions
      active={tv}
      onToggle={onToggleTV}
      onVideoOnly={player ? () => void player?.toggleFullscreen() : undefined}
    />
    <button class="button secondary" onclick={onLeave}>
      <span>Leave <span class="phone-hidden">room</span></span>
    </button>{#if !tv}<button
        class="button primary invite"
        aria-expanded={invitationExpanded}
        aria-controls="room-invitation"
        onclick={() => (invitationExpanded = !invitationExpanded)}
      >
        <Icon name="link" /><span>
          Invite <span class="phone-hidden">friends</span>
        </span><span class="room-code phone-hidden">
          {room.code}
        </span>
      </button>{/if}
  </div>
{/snippet}
<div
  class={[
    'room-view',
    {
      docked,
      tv: tvLayout,
      regular: !docked && !tv && !(theater && room.current),
      silent: !room.current,
      starting: !room.current && tab === 'queue',
      typing,
      'room-tab': roomTab,
    },
  ]}
  id="room"
  tabindex="-1"
  bind:this={root}
  onscroll={() => (scrolled[tab] = root.scrollTop)}
>
  <div class="room-heading" id="room-details" tabindex="-1">
    <PageToolbar title={room.name} actions={roomPageActions} compact={tv} />
  </div>
  <div class="room-share">
    <RoomSharing
      code={room.code}
      {tv}
      bind:expanded={invitationExpanded}
      showToggle={false}
      id="room-invitation"
    />
    {#if tvLayout && room.queue.length}
      <section class="tv-next" aria-labelledby="tv-next-title">
        <h2 id="tv-next-title">Up next</h2>
        <ol>
          {#each room.queue.slice(0, 5) as video, index (`${video.entryId ?? video.id}:${index}`)}
            <li>
              <TrackThumbnail image={video.image} />
              <div>
                <strong>{video.title}</strong><span>{video.artist}</span>
              </div>
            </li>
          {/each}
        </ol>
      </section>
    {/if}
    {#if tvLayout}<ReactionBar {room} subscribe={client?.onReaction} tv />{/if}
  </div>
  {#snippet roomControls()}
    <RoomSettings {room} {view} {client} bind:invitation />
  {/snippet}
  <div class="listening-grid">
    <section class="now-playing" aria-labelledby="now-title" id="room-player" tabindex="-1">
      <div class="player-bar section-heading">
        <h2 id="now-title" class="sr-only">Now playing</h2>
        <span>
          <Icon name="music" size={15} />{room.isPublic ? 'Public room' : 'Private room'} · {room.isHost
            ? "You're the host"
            : 'Listening together'}
        </span>
        <div class="top-status">
          <span class={['status-dot', { online: view.connection === 'connected' }]}
          ></span>{view.connection === 'connected'
            ? 'Connected'
            : view.connection === 'reconnecting'
              ? 'Reconnecting…'
              : view.connection === 'connecting'
                ? 'Connecting…'
                : 'Make yourself at home'}
        </div>
      </div>
      {#if room.current}
        {#snippet transportFooter()}
          {#if room.current}<div class="playback-footer">
              <div class="track-meta">
                <h2>{room.current.title}</h2>
                <p>{room.current.artist}</p>
              </div>
              <div class="playback-progress">
                <SongProgress song={room.current} position={target.position} />
              </div>
              <div class="transport">
                <button
                  class="button secondary next-track"
                  aria-label="Next track"
                  disabled={!room.isHost || view.busy || view.connection !== 'connected'}
                  onclick={() => {
                    void client?.control('next');
                  }}
                >
                  <Icon name="next" /><span>Next track</span>
                </button>
              </div>
            </div>
            {#if !room.isHost}<p class="permission-note host-note">
                The host controls playback. Everyone can add to the queue.
              </p>{/if}
            {#if !tvLayout}<ReactionBar {room} subscribe={client?.onReaction} />{/if}{/if}
        {/snippet}
        <RoomAudio
          bind:this={player}
          {room}
          autoStart
          settings={roomControls}
          settingsLabel="Room settings"
          footer={transportFooter}
          position={target.position}
          playing={target.playing}
          clock={() => client?.playback() ?? target}
          canControl={room.isHost && view.connection === 'connected'}
          controlBusy={view.busy}
          onIntent={async (intent) => {
            if (
              !client ||
              view.room?.code !== intent.code ||
              view.room.current?.id !== intent.videoId ||
              view.room.playbackKey !== intent.playbackKey ||
              !view.room.isHost
            )
              return false;
            return client.controlNative(intent.action, intent.position);
          }}
        />
      {:else}
        {#snippet firstSongAction()}
          <button class="button primary" onclick={() => void openSearch()}>
            <Icon name="search" />Choose a song
          </button>
        {/snippet}
        <div class="empty-stage">
          <h2 class="sr-only">Every great night starts with one song.</h2>
          <div class="empty-stage-scene">
            <LazyScenery composition="room" action={firstSongAction} />
          </div>
        </div>
        <details class="room-settings-empty">
          <summary>Room settings</summary>{@render roomControls()}
        </details>
      {/if}
      {#if docked}
        <div class="dock-bar">
          {#if room.current}
            <p><strong>{room.current.title}</strong><span>{room.current.artist}</span></p>
          {/if}
          <button class="button secondary" onclick={back} title={`Back to ${room.name}`}>
            <span>Back to {room.name}</span>
          </button>
        </div>
      {/if}
      <div class="player-extras">
        <RoomSocial {room} />
      </div>
    </section>
    <div class="room-side" id="room-workspace">
      <MusicWorkspace
        bind:active={panel}
        searchInputId="search"
        queueCount={room.queue.length}
        extra={{ label: 'Room', controls: 'room-details' }}
        bind:extraActive={roomTab}
      >
        {#snippet search()}<RoomSearch {view} {client} />{/snippet}
        {#snippet upNext(starters)}
          <RoomQueue
            {room}
            {client}
            {starters}
            disabled={view.busy || view.connection !== 'connected'}
          />
        {/snippet}
        {#snippet library()}
          {#await import('#lib/library/MusicLibrary.svelte')}
            <p class="search-summary" role="status">Opening your library…</p>
          {:then { default: MusicLibrary }}
            <MusicLibrary
              tracks={[...(room.current ? [room.current] : []), ...room.queue]}
              history={room.history ?? []}
              capacity={roomQueueCapacity(room.queue.length, room.requests?.length)}
              pendingIds={room.requests?.map((video) => video.id) ?? []}
              busy={view.busy || importing || view.connection !== 'connected'}
              {onAdd}
            />
          {:catch}
            <div class="error-message" role="alert">
              <p>The library could not load. Check your connection and reload the page.</p>
              <button class="button secondary" onclick={() => location.reload()}>
                Reload page
              </button>
            </div>
          {/await}
        {/snippet}
      </MusicWorkspace>
    </div>
  </div>
  {#if roomTab && !docked}<div class="elsewhere">{@render elsewhere()}</div>{/if}
  {@render problems()}
</div>

<style>
  .room-heading {
    display: block;
    margin: 0;
  }
  .listening-grid {
    grid-template-columns: minmax(0, 1fr) clamp(340px, 28vw, 520px);
    gap: 24px;
  }
  .empty-stage {
    --empty-stage-height: clamp(240px, calc(100svh - 300px), 1440px);
    display: grid;
    place-items: center;
    height: var(--empty-stage-height);
    grid-template-columns: minmax(0, 1fr);
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    overflow: hidden;
  }
  .empty-stage-scene {
    width: min(100%, calc(var(--empty-stage-height) * 16 / 9));
    aspect-ratio: 16 / 9;
    max-height: 100%;
  }
  @media (max-width: 999px) {
    .empty-stage {
      height: auto;
      aspect-ratio: 16 / 9;
    }
    .empty-stage-scene {
      width: 100%;
    }
  }
  .now-playing {
    min-width: 0;
    overflow: clip;
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    background: #111113;
  }
  .player-bar {
    min-height: 44px;
    margin: 0;
    padding: 12px 20px;
    border-bottom: 1px solid var(--line);
    color: var(--muted);
    font-size: 12px;
  }
  .player-bar > span {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .now-playing :global(.audio-stage:not(.fullscreen)) {
    border: 0;
    border-radius: 0;
  }
  .now-playing :global(.player-status) {
    margin: 0;
    padding: 10px 20px;
    border-bottom: 1px solid var(--line);
    background: #0e0e11;
  }
  .now-playing :global(.local-sync) {
    margin: 0;
    padding: 18px 20px;
    border: 0;
    border-top: 1px solid var(--line);
    border-radius: 0;
    background: transparent;
  }
  .now-playing :global(.audio-message) {
    margin: 16px;
  }
  .playback-footer {
    display: flex;
    align-items: center;
    gap: 20px;
    padding: 18px 20px;
    flex-wrap: wrap;
  }
  .playback-footer .track-meta {
    padding: 0;
    flex: 1;
    min-width: 120px;
  }
  .playback-footer .track-meta h2 {
    margin: 0;
    font-size: 18px;
    letter-spacing: -0.4px;
  }
  .playback-footer .track-meta p {
    margin-top: 4px;
    font-size: 13px;
  }
  .playback-progress {
    order: 1;
    flex: 1 0 100%;
  }
  .host-note {
    margin: 0;
    padding: 0 20px 18px;
  }
  .transport {
    flex-wrap: wrap;
  }
  .next-track {
    padding: 10px;
    min-width: 44px;
  }
  .next-track span {
    display: none;
  }
  .room-settings-empty {
    padding: 18px 20px;
    border-top: 1px solid var(--line);
  }
  .room-settings-empty > summary {
    cursor: pointer;
    color: var(--muted);
    font-weight: 650;
  }
  .player-extras :global(.room-social) {
    margin: 0;
    padding: 14px 20px;
    border: 0;
    border-top: 1px solid var(--line);
    border-radius: 0;
    background: transparent;
  }
  .player-extras :global(.social-heading) {
    padding: 0;
  }
  .player-extras :global(.social-heading p) {
    font-size: 13px;
    line-height: 1.5;
  }
  .player-extras :global(.social-body) {
    padding: 18px 0 6px;
  }
  .player-extras :global(.social-heading h2) {
    margin: 0 0 2px;
    font-size: 14px;
    letter-spacing: normal;
  }
  .player-extras :global(.social-heading .eyebrow) {
    display: none;
  }
  .room-side {
    min-width: 0;
    max-height: calc(100dvh - 48px);
    overflow: auto;
    scrollbar-width: thin;
    scrollbar-gutter: stable;
    position: sticky;
    top: 24px;
  }
  /* While Open rooms is shown the player keeps playing in a corner. It is moved by style
     alone, because an iframe that moves in the document loads again. */
  .docked .listening-grid {
    display: block;
  }
  .docked .now-playing {
    position: fixed;
    z-index: 20;
    right: max(24px, env(safe-area-inset-right));
    bottom: max(24px, env(safe-area-inset-bottom));
    width: 420px;
    box-shadow: 0 18px 60px #000b;
  }
  .docked > :not(.listening-grid),
  .docked .room-side,
  .docked .now-playing > :global(:not(.dock-bar, .player-area)) {
    display: none;
  }
  .docked :global(.audio-message) {
    margin: 0;
    border-width: 1px 0;
    border-radius: 0;
  }
  .docked :global(.audio-prompt :is(.cover, .record, p)) {
    display: none;
  }
  .dock-bar {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 12px 12px 12px 18px;
  }
  .dock-bar p {
    flex: 1 1 0;
    min-width: 0;
    line-height: 1.4;
  }
  .dock-bar :is(strong, p > span, button span) {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dock-bar strong {
    font-size: 14px;
  }
  .dock-bar p > span {
    color: var(--muted);
    font-size: 12px;
  }
  .dock-bar button {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 56%;
    min-height: 44px;
    margin-left: auto;
    padding-block: 9px;
  }
  @media (max-width: 900px) and (max-height: 500px) {
    .docked .now-playing {
      right: max(12px, env(safe-area-inset-right));
      bottom: max(12px, env(safe-area-inset-bottom));
      width: 360px;
    }
  }
  @media (max-width: 700px) and (min-height: 501px) {
    .docked .now-playing {
      right: 0;
      bottom: 0;
      width: 100%;
      border-width: 1px 0 0;
      border-radius: 0;
    }
    .dock-bar {
      padding: 10px 12px calc(10px + env(safe-area-inset-bottom)) 16px;
    }
  }
  .now-playing:has(:global(.fullscreen-fallback)) {
    z-index: 1000;
  }
  /* A TV shows the music. The settings are one press away, outside TV mode. */
  :global(.tv-mode) {
    --tv-control-space: clamp(262px, 13.65vw, 524px);
  }
  :global(.tv-mode) :global(.player-status) {
    background: transparent;
    padding-inline: 0;
  }
  :global(.tv-mode) :global(.local-sync),
  :global(.tv-mode) :global(.control-scope),
  :global(.tv-mode) .room-side,
  :global(.tv-mode) .player-extras,
  :global(.tv-mode) .room-settings-empty {
    display: none;
  }
  :global(.tv-mode) .now-playing {
    position: static;
    overflow: visible;
    border: 0;
    background: transparent;
  }
  :global(.tv-mode) .playback-footer {
    padding: 8px 0;
    /* The progress line must fit in the height the video leaves. */
    row-gap: 4px;
  }
  .elsewhere {
    display: none;
  }
  .room-view:focus,
  .room-heading:focus {
    outline: 0;
  }
  @media (max-width: 900px) {
    .listening-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  /* A phone: the video on top, one tab at a time beneath it. The whole view follows the
     space the on-screen keyboard leaves, and only the tab scrolls. The page's own order in
     the document is kept, so the player never moves in it. */
  @media (max-width: 900px), (max-width: 960px) and (max-height: 500px) {
    .regular {
      --stage-height: max(200px, min(56.25vw, 45vh));
      position: fixed;
      z-index: 10;
      top: var(--view-top, 0);
      left: 0;
      right: 0;
      height: 100vh;
      height: var(--view-height, 100dvh);
      display: flex;
      flex-direction: column;
      overflow: hidden auto;
      overscroll-behavior: contain;
      scrollbar-width: none;
      scroll-padding-block: calc(var(--stage-height) + 90px) 80px;
      padding-top: env(safe-area-inset-top);
    }
    .regular :is(.listening-grid, .now-playing, .room-side),
    .regular :global(:is(.player-area, .music-workspace)) {
      display: contents;
    }
    .regular > *,
    .regular :global(:is(.now-playing, .player-area, .room-side, .music-workspace) > *) {
      flex: none;
      order: 4;
    }
    .regular :global(.audio-stage:not(.fullscreen)) {
      order: 0;
      position: sticky;
      top: 0;
      z-index: 5;
      height: var(--stage-height);
      min-height: 200px;
      aspect-ratio: auto;
    }
    .regular .playback-footer {
      order: 1;
      position: sticky;
      top: var(--stage-height);
      z-index: 5;
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 6px 12px;
      padding: 10px 16px;
      border-bottom: 1px solid var(--line);
      background: #111113;
    }
    .regular .track-meta :is(h2, p) {
      margin: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      line-height: 1.4;
    }
    .regular .track-meta h2 {
      font-size: 15px;
    }
    .regular .playback-progress {
      grid-column: 1 / -1;
    }
    .regular :global(.audio-message) {
      order: 2;
      margin: 12px 16px 0;
    }
    .regular :global(.player-status) {
      order: 2;
      padding-inline: 16px;
    }
    .regular :global(.workspace-panel) {
      min-height: 0;
    }

    /* What belongs to the room waits on its own tab. Its name and the connection stay
       readable for a screen reader on every tab. */
    .regular:not(.room-tab, .starting) :global(.page-actions),
    .regular:not(.room-tab) :global(:is(.reaction-bar, .local-sync)),
    .regular:not(.room-tab) :global(.player-status.well),
    .regular:not(.room-tab) :is(.player-extras, .room-share, .room-settings-empty),
    .regular.room-tab :global(.workspace-panel),
    .regular:not(.starting) .empty-stage {
      display: none;
    }
    .regular:not(.room-tab, .starting) .room-heading,
    .regular:not(.room-tab) :is(.player-bar, .host-note) {
      position: absolute;
      width: 1px;
      height: 1px;
      min-height: 0;
      padding: 0;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .regular:is(.room-tab, .starting) .room-heading {
      order: 3;
      padding: 18px 16px 16px;
    }
    .regular.room-tab :global(.player-status.well) {
      order: 4;
      border: 0;
      background: transparent;
      padding-top: 0;
    }
    .regular.room-tab .player-extras {
      order: 5;
    }
    .regular.room-tab :global(.local-sync) {
      order: 6;
    }
    .regular.room-tab .elsewhere {
      order: 7;
      display: block;
      padding-top: 12px;
      border-top: 1px solid var(--line);
    }
    .regular :global(:is(.room-social, .local-sync, .room-settings-empty)) {
      padding-inline: 16px;
    }
    .elsewhere > :global(nav) {
      padding-inline: 11px;
    }
    .regular .player-bar,
    .regular .host-note {
      padding-inline: 16px;
    }
    .regular .player-bar {
      border: 0;
      padding-top: 0;
    }
    .regular :global(.page-toolbar) {
      margin: 0;
      gap: 12px;
    }

    .regular > :global(.error-message) {
      order: 8;
      bottom: calc(78px + env(safe-area-inset-bottom));
      z-index: 4;
      margin: 12px;
      box-shadow: 0 12px 40px #000c;
    }
    .regular :global(.workspace-nav) {
      order: 9;
      position: sticky;
      top: auto;
      bottom: 0;
      z-index: 6;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      margin-top: auto;
      padding: 6px 12px calc(6px + env(safe-area-inset-bottom));
      border-top: 1px solid var(--line);
      border-bottom: 0;
    }
    .regular.typing {
      scroll-padding-block: calc(var(--stage-height) + 8px) 8px;
    }
    .regular.typing :global(.workspace-nav),
    .regular.typing .playback-footer {
      display: none;
    }
    .regular :global(.workspace-nav button) {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-height: 54px;
      padding: 6px 4px;
      border: 0;
      font-size: 11px;
    }
    .regular :global(.workspace-nav button.chosen) {
      box-shadow: inset 0 2px var(--red);
    }
    .regular :global(.workspace-nav button > svg) {
      display: block;
    }
    .regular :global(.workspace-nav .count) {
      position: absolute;
      top: 4px;
      left: calc(50% + 9px);
      min-width: 18px;
      padding: 1px 5px;
      border-radius: 9px;
      background: #3a3e49;
      color: var(--text);
      line-height: 1.5;
    }
    .regular :global(.workspace-nav .long-name) {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }
  /* Turned sideways the video stands beside the tabs. */
  @media (max-width: 960px) and (min-width: 520px) and (max-height: 500px) {
    .regular:not(.silent) {
      --stage-width: max(356px, min(54vw, calc((100vh - 84px) * 16 / 9)));
      --stage-height: max(200px, calc(var(--stage-width) * 9 / 16));
      --stage-left: env(safe-area-inset-left);
      padding-left: calc(var(--stage-left) + var(--stage-width));
      padding-right: env(safe-area-inset-right);
      scroll-padding-block: 12px 80px;
    }
    .regular :global(.audio-stage:not(.fullscreen)),
    .regular .playback-footer {
      position: fixed;
      left: var(--stage-left);
      width: var(--stage-width);
    }
    .regular :global(.audio-stage:not(.fullscreen)) {
      top: var(--view-top, 0);
    }
    .regular .playback-footer {
      top: calc(var(--view-top, 0px) + var(--stage-height));
      border: 0;
    }
  }
  :global(.tv-mode) .room-heading {
    grid-column: 1 / -1;
    margin: 0;
  }
  :global(.tv-mode) .room-share {
    grid-column: 2;
    grid-row: 2;
    display: flex;
    flex-direction: column;
    gap: var(--tv-gap);
  }
  /* Takes only the space the video leaves. Songs that do not fit wrap into a
     hidden second column, so a row is never cut in half. */
  .tv-next {
    flex: 1;
    min-height: 0;
    contain: size;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .tv-next h2 {
    margin: 0;
    font-size: var(--tv-body);
    color: var(--muted);
  }
  .tv-next ol {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-flow: column wrap;
    gap: 14px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .tv-next li {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: var(--tv-body);
  }
  .tv-next li > div {
    min-width: 0;
  }
  .tv-next strong,
  .tv-next li > div > span {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    line-height: 1.45;
  }
  .tv-next li > div > span {
    color: var(--muted);
  }
  :global(.tv-mode) .listening-grid {
    grid-column: 1;
    grid-row: 2;
    display: block;
  }
  :global(.tv-mode) :global(.playback-diagnostics) {
    display: none;
  }
  :global(.tv-mode) .section-heading,
  :global(.tv-mode) .host-note {
    display: none;
  }
  :global(.tv-mode) .track-meta p {
    margin: 0;
    font-size: var(--tv-body);
    line-height: 1.45;
  }
  :global(.tv-mode) .track-meta {
    margin: 0;
    padding: 0;
  }
  :global(.tv-mode) .track-meta h2 {
    font-size: var(--tv-track);
    margin: 0;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  :global(.tv-mode) :global(.audio-stage:not(.fullscreen)) {
    width: min(100%, calc((100dvh - var(--tv-control-space)) * 16 / 9));
    margin-inline: auto;
  }
  .tv {
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--tv-sidebar);
    gap: var(--tv-gap);
  }
  @media (max-width: 700px) {
    .tv {
      display: block;
    }
    :global(.tv-mode) .room-share {
      margin-block: 16px;
    }
    .tv-next {
      display: none;
    }
    :global(.tv-mode) .listening-grid {
      margin-bottom: 20px;
    }
    :global(.tv-mode) :global(.audio-stage:not(.fullscreen)) {
      width: 100%;
    }
  }
</style>
