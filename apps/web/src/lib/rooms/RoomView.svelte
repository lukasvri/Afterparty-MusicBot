<script lang="ts">
  import { onMount, tick as afterRender, type Snippet } from 'svelte';
  import PageToolbar from '#lib/ui/PageToolbar.svelte';
  import TheaterToggle from '#lib/ui/TheaterToggle.svelte';
  import TvModeActions from '#lib/ui/TvModeActions.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import LazyScenery from '#lib/ui/LazyScenery.svelte';
  import MusicWorkspace from '#lib/ui/MusicWorkspace.svelte';
  import TvUpNext from './TvUpNext.svelte';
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
    remote,
    docked,
    importing,
    onAdd,
    onToggleTV,
    onLeave,
    onWatch,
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
    /** Opened from the code on a TV: everything but the video, until it is asked for. */
    remote: boolean;
    /** Open rooms is shown, and the room waits behind it. */
    docked: boolean;
    importing: boolean;
    onAdd: (ids: readonly string[]) => Promise<void>;
    onToggleTV: () => void;
    onLeave: () => void;
    onWatch: () => void;
    onBack: () => void;
    /** The rest of the website. A phone shows it on the Room tab, in place of the page's header. */
    elsewhere: Snippet;
    /** Something went wrong, and what can be done about it. */
    problems: Snippet;
  } = $props();
  const tvLayout = $derived(tv && !docked);
  const PHONE = '(max-width: 900px), (max-width: 960px) and (max-height: 500px)';
  let inviting = $state(false);
  let inviteButton = $state<HTMLButtonElement>();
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
  function closeInvitation() {
    inviting = false;
    inviteButton?.focus({ preventScroll: true });
  }
  async function openSearch() {
    panel = 'discover';
    roomTab = false;
    await afterRender();
    document.getElementById('search')?.focus();
  }
  $effect(() => {
    if (tv || docked) inviting = false;
  });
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

{#snippet nextTrack()}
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
{/snippet}
{#snippet roomPageActions()}
  <div class="room-actions">
    {#if room.current && !tv && !docked && !remote}<TheaterToggle
        bind:active={theater}
        controls="room-player"
      />{/if}
    {#if tvLayout && room.current && room.isHost}{@render nextTrack()}{/if}
    {#if !remote}<TvModeActions
        active={tv}
        resting={!docked && !(room.current && room.playing)}
        onToggle={onToggleTV}
        onVideoOnly={player ? () => void player?.toggleFullscreen() : undefined}
      />{/if}
    <button class="button secondary" onclick={onLeave}>
      <span>Leave <span class="phone-hidden">room</span></span>
    </button>{#if !tv}<button
        class="button primary invite"
        bind:this={inviteButton}
        aria-expanded={inviting}
        aria-controls="room-invitation"
        onclick={() => (inviting = !inviting)}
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
      remote,
      tv: tvLayout,
      'tv-grid': tvLayout,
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
  {#if tvLayout}<div class="tv-side">
      <p class="tv-name">{room.name}</p>
      <RoomSharing code={room.code} tv />
      <TvUpNext queue={room.queue} />
      <ReactionBar {room} subscribe={client?.onReaction} tv />
    </div>{/if}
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
            : view.coasting
              ? 'Room service restarting…'
              : view.connection === 'reconnecting'
                ? 'Reconnecting…'
                : view.connection === 'connecting'
                  ? 'Connecting…'
                  : 'Make yourself at home'}
        </div>
      </div>
      {#if room.current}
        {#snippet transportFooter()}
          {#if room.current}<div class={['playback-footer', { 'tv-song': tvLayout }]}>
              <div class="track-meta">
                <h2>{room.current.title}</h2>
                <p>{room.current.artist}</p>
              </div>
              <div class="playback-progress">
                <SongProgress song={room.current} position={target.position} />
              </div>
              {#if !tvLayout}<div class="transport">
                  {#if remote && room.isHost}<button
                      class="button secondary next-track"
                      aria-label={room.playing ? 'Pause for everyone' : 'Play for everyone'}
                      disabled={view.busy || view.connection !== 'connected'}
                      onclick={() => {
                        void client?.control(room.playing ? 'pause' : 'play');
                      }}
                    >
                      <Icon name={room.playing ? 'pause' : 'play'} />
                    </button>{/if}
                  {@render nextTrack()}
                </div>{/if}
            </div>
            {#if !room.isHost}<p class="permission-note host-note">
                The host controls playback. Everyone can add to the queue.
              </p>{/if}
            {#if !tvLayout}<ReactionBar {room} subscribe={client?.onReaction} />{/if}{/if}
        {/snippet}
        <RoomAudio
          bind:this={player}
          {room}
          autoStart={!remote}
          {remote}
          onStart={onWatch}
          onPlaybackError={(failed) => client?.setUnplayable(failed)}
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
      {#if inviting && !tvLayout && !docked}<div class="invite-panel">
          <RoomSharing code={room.code} id="room-invitation" onClose={closeInvitation} />
        </div>{/if}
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
  .invite-panel {
    margin-bottom: 16px;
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
  @media (max-width: 900px) and (min-width: 520px) and (max-height: 500px) {
    .docked .now-playing {
      right: max(12px, env(safe-area-inset-right));
      bottom: max(12px, env(safe-area-inset-bottom));
      width: 360px;
    }
  }
  /* An open keyboard leaves no corner that is free, so the player waits after the list. */
  @media (max-width: 519px) and (max-height: 500px) {
    .docked .now-playing {
      position: static;
      width: 100%;
      margin-top: 16px;
      box-shadow: none;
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
  .tv .room-side,
  .tv .player-extras,
  .tv .player-bar,
  .tv .host-note,
  .tv .room-settings-empty {
    display: none;
  }
  .tv .now-playing {
    position: static;
    overflow: visible;
    border: 0;
    background: transparent;
  }
  @media (min-width: 701px) {
    .tv .room-heading {
      position: absolute;
      margin: 0;
    }
  }
  .tv .playback-footer {
    display: block;
    padding-inline: 0;
    padding-bottom: 0;
  }
  .tv .listening-grid {
    display: block;
    min-width: 0;
  }
  /* A remote has no player, so its place is one row that says how to get one. */
  .remote :global(.audio-stage) {
    min-height: 0;
    aspect-ratio: auto;
    border-bottom: 1px solid var(--line);
    background: none;
  }
  .remote :global(.audio-stage .audio-prompt) {
    position: static;
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: flex-start;
    gap: 14px;
    padding: 12px 16px;
    text-align: left;
    background: none;
  }
  .remote :global(.audio-stage .audio-prompt :is(.cover, .record, .backdrop)),
  .remote :global(.player-status) {
    display: none;
  }
  .remote :global(.audio-stage .audio-prompt p) {
    flex: 1 1 0;
    min-width: 0;
    margin: 0;
    font-size: 13px;
    line-height: 1.45;
  }
  .remote :global(.audio-stage .audio-prompt .button) {
    order: 1;
    flex: none;
    min-height: 44px;
    padding: 10px 16px;
    font-size: 14px;
  }
  .remote .transport {
    display: flex;
    flex-wrap: nowrap;
    gap: 8px;
  }
  .docked.remote :global(.audio-stage) {
    display: none;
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
    .regular:not(.room-tab) :is(.player-extras, .room-settings-empty),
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
      position: sticky;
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
    /* The invitation covers the tabs, and stops where the video begins. Its lower edge is
       placed from the top, because 100vh also counts what the browser's own bars cover. */
    .regular .invite-panel {
      position: fixed;
      right: 0;
      top: calc(var(--view-top, 0px) + var(--view-height, 100vh));
      left: 0;
      transform: translateY(-100%);
      z-index: 7;
      max-height: calc(var(--view-height, 100vh) - var(--stage-height) - 12px);
      overflow: auto;
      overscroll-behavior: contain;
      margin: 0;
      border-top: 1px solid var(--line);
      border-radius: 18px 18px 0 0;
      background: #121214;
      box-shadow: 0 -18px 60px #000b;
    }
    .regular .invite-panel :global(.invitation) {
      padding-bottom: calc(20px + env(safe-area-inset-bottom));
      border: 0;
      border-radius: 0;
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
  @media (max-width: 900px), (max-width: 960px) and (max-height: 500px) {
    .regular.remote {
      --stage-height: 0px;
    }
    .regular.remote :global(.audio-stage) {
      order: 2;
      position: relative;
      top: auto;
      height: auto;
      min-height: 0;
    }
  }
  /* Turned sideways the video stands beside the tabs. */
  @media (max-width: 960px) and (min-width: 520px) and (max-height: 500px) {
    .regular:not(.silent, .remote) {
      --stage-width: max(356px, min(54vw, calc((100vh - 84px) * 16 / 9)));
      --stage-height: max(200px, calc(var(--stage-width) * 9 / 16));
      --stage-left: env(safe-area-inset-left);
      padding-left: calc(var(--stage-left) + var(--stage-width));
      padding-right: env(safe-area-inset-right);
      scroll-padding-block: 12px 80px;
    }
    .regular:not(.remote) :global(.audio-stage:not(.fullscreen)),
    .regular:not(.remote) .playback-footer {
      position: fixed;
      left: var(--stage-left);
      width: var(--stage-width);
    }
    .regular:not(.remote) :global(.audio-stage:not(.fullscreen)) {
      top: var(--view-top, 0);
    }
    .regular:not(.remote) .playback-footer {
      top: calc(var(--view-top, 0px) + var(--stage-height));
      border: 0;
    }
    .regular .invite-panel {
      left: calc(var(--stage-left, 0px) + var(--stage-width, 0px));
      max-height: var(--view-height, 100vh);
      border-radius: 0;
    }
  }
</style>
