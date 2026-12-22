<script lang="ts">
  import AppHeader from '#lib/ui/AppHeader.svelte';
  import AppFooter from '#lib/ui/AppFooter.svelte';
  import PageToolbar from '#lib/ui/PageToolbar.svelte';
  import TheaterToggle from '#lib/ui/TheaterToggle.svelte';
  import TvModeActions from '#lib/ui/TvModeActions.svelte';
  import { roomQueueCapacity } from '../../../../services/core/src/protocol.ts';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import Ambience from '#lib/ui/Ambience.svelte';

  import { onMount, tick as afterRender, type Snippet } from 'svelte';
  import { page } from '$app/state';
  import { createRoomClient, type RoomClientState } from '#lib/rooms/room-client.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import MusicWorkspace from '#lib/ui/MusicWorkspace.svelte';
  import RoomAudio from '#lib/rooms/RoomAudio.svelte';
  import ReactionBar from '#lib/social/ReactionBar.svelte';
  import RoomSocial from '#lib/social/RoomSocial.svelte';
  import RoomDirectory from '#lib/rooms/RoomDirectory.svelte';
  import RoomSharing from '#lib/rooms/RoomSharing.svelte';
  import RoomQueue from '#lib/rooms/RoomQueue.svelte';
  import SongProgress from '#lib/rooms/SongProgress.svelte';
  import { browserStorage } from '../../../../lib/browser-storage.ts';
  import { time } from '../../../../lib/types.ts';
  import { loadYoutube } from '../../../../lib/youtube-player.ts';
  import type { ConcertRecording } from '../../../../lib/concert-catalog.ts';

  // The server knows from the address what is being opened, so a shared link never
  // shows the welcome page while its room loads.
  const opened = page.url.searchParams;
  const openedRoom = opened.get('room')?.toUpperCase() ?? '';

  let client = $state<ReturnType<typeof createRoomClient>>();
  let view = $state<RoomClientState>({
    room: null,
    connection: 'idle',
    busy: false,
    retrying: false,
    error: '',
    searching: false,
    searchIncomplete: false,
    searchError: '',
    results: [],
    query: '',
    receivedAt: 0,
  });
  let roomName = $state(''),
    roomCode = $state(/^[A-Z0-9]{8}$/.test(openedRoom) ? openedRoom : ''),
    query = $state(''),
    invitationExpanded = $state(false);
  let panel = $state<'queue' | 'discover' | 'library'>('queue');
  let opening = $state(Boolean(openedRoom));
  let directory = $state(opened.get('view') === 'rooms'),
    publicRoom = $state(false),
    displayName = $state('');
  let importing = $state(false),
    invitationLink = $state(''),
    invitationError = $state('');
  let theater = $state(false);
  let tick = $state(0);
  let tv = $state(opened.get('tv') === '1');
  let player = $state<RoomAudio>();
  let welcomeScene = $state(false);
  async function findMusic() {
    panel = 'discover';
    await afterRender();
    document.getElementById('search')?.focus();
  }
  async function openMusic(value: 'player' | typeof panel) {
    if (value !== 'player') panel = value;
    await afterRender();
    const destination = document.getElementById(
      value === 'player' ? 'room-player' : 'room-workspace',
    );
    destination?.scrollIntoView({ block: 'start' });
    if (value === 'discover') document.getElementById('search')?.focus({ preventScroll: true });
    else if (value === 'player') destination?.focus({ preventScroll: true });
    else
      destination
        ?.querySelector<HTMLElement>(`[data-panel="${value}"]`)
        ?.focus({ preventScroll: true });
  }
  const room = $derived(view.room);
  // Decided from the address already, so a TV never flashes the menu while opening.
  const tvLayout = $derived(tv && !directory && (Boolean(room) || opening));
  // A link preview is public. It says what the link is for, never which room it opens.
  const startTitle = 'Your music. Your people.';
  const sharedTitle = openedRoom ? 'You’re invited to listen together' : startTitle;
  const sharedText = openedRoom
    ? 'Open the room and hear the same song at the same moment. No account needed.'
    : 'A listening room for your people. Find a song, build a queue and listen together with Afterparty.';
  const target = $derived.by(() => {
    void tick;
    void view.room;
    void view.receivedAt;
    void view.connection;
    return client?.playback() ?? { position: 0, playing: false, stale: false, startsIn: 0 };
  });
  /** A press before the page works would be lost without a trace. */
  let ready = $state(false);
  onMount(() => {
    ready = true;
    let answered = false;
    // One failed read is not the end: the client keeps trying, so keep waiting too.
    const finishOpening = () => {
      if (!opening || !answered || (view.retrying && !view.room)) return;
      opening = false;
      welcomeScene ||= !view.room;
    };
    displayName = browserStorage.get('afterparty-display-name') ?? '';
    client = createRoomClient();
    const unsubscribe = client.subscribe((value) => {
      const changedRoom = value.room && value.room.code !== view.room?.code;
      if (changedRoom) invitationExpanded = false;
      if (view.room && !value.room) {
        invitationLink = '';
        invitationError = '';
        invitationExpanded = false;
      }
      view = value;
      // Initial reads can fail after creation. Keep the room recoverable when
      // polling eventually succeeds, even after the creating promise returned.
      if (
        changedRoom &&
        new URL(location.href).searchParams.get('room')?.toUpperCase() !== value.room?.code
      )
        rememberRoom();
      finishOpening();
    });
    const initialUrl = new URL(location.href);
    const initial = initialUrl.searchParams.get('room');
    welcomeScene = !initial;
    // The player's own script takes as long as the room. Fetch both at once.
    if (initial) void loadYoutube().catch(() => {});
    const access = new URLSearchParams(initialUrl.hash.slice(1));
    const invitation = access.get('host') ?? undefined;
    const credential = access.get('access');
    if (initial && /^[A-Z0-9]{8}$/.test(initial) && credential && /^[a-f0-9]{64}$/.test(credential))
      browserStorage.set(`afterparty-host:${initial}`, credential);
    if (initialUrl.hash) {
      initialUrl.hash = '';
      history.replaceState(history.state, '', initialUrl);
    }
    if (initial)
      void client.join(initial, invitation).finally(() => {
        answered = true;
        finishOpening();
      });
    const timer = setInterval(() => {
      tick++;
    }, 250);
    return () => {
      clearInterval(timer);
      unsubscribe();
      client?.destroy();
    };
  });
  async function join() {
    if (await client?.join(roomCode)) rememberRoom();
  }
  async function create() {
    if (await client?.create(roomName.trim() || 'The listening room', publicRoom)) {
      panel = 'discover';
      rememberRoom();
    }
  }
  // A set chosen on the front page that could not be added to its new room yet.
  let waiting = $state<{ set: ConcertRecording; code: string }>();
  const waitingSet = $derived(waiting && waiting.code === room?.code ? waiting.set : undefined);
  async function startSet(set: ConcertRecording) {
    if (!(await client?.create(`${set.artist} · ${set.eventName}`.slice(0, 48)))) return;
    panel = 'queue';
    rememberRoom();
    await addSet(set);
  }
  async function addSet(set: ConcertRecording) {
    waiting = undefined;
    const code = view.room?.code;
    try {
      await addTracks([set.videoId]);
    } catch {
      if (code && view.room?.code === code) waiting = { set, code };
    }
  }
  function rememberRoom() {
    if (!view.room) return;
    directory = false;
    const url = new URL(location.href);
    url.searchParams.delete('view');
    url.searchParams.set('room', view.room.code);
    history.replaceState(history.state, '', url);
  }
  async function invite(type: 'cohost' | 'transfer') {
    invitationError = '';
    invitationLink = '';
    const code = view.room?.code;
    const token = await client?.createInvitation(type);
    if (!token || view.room?.code !== code) return;
    const url = new URL('/', location.origin);
    url.searchParams.set('room', code!);
    url.hash = new URLSearchParams({ host: token }).toString();
    invitationLink = url.href;
    try {
      await navigator.clipboard.writeText(url.href);
    } catch {
      invitationError = 'Copy the invitation link below.';
    }
  }
  async function addTracks(ids: readonly string[]) {
    if (!client || importing) throw new Error('Another addition is still in progress.');
    importing = true;
    try {
      await client.append(ids);
    } finally {
      importing = false;
    }
  }
  function leave() {
    opening = false;
    waiting = undefined;
    welcomeScene = true;
    tv = false;
    client?.leave();
    panel = 'queue';
    invitationLink = '';
    invitationError = '';
    invitationExpanded = false;
    history.replaceState(history.state, '', '/');
  }
  function toggleTV() {
    tv = !tv;
    const url = new URL(location.href);
    if (tv) url.searchParams.set('tv', '1');
    else url.searchParams.delete('tv');
    history.replaceState(history.state, '', url);
  }
  function goHome(event: MouseEvent) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    leave();
  }
  function goListening(event: MouseEvent) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (!room) return goHome(event);
    event.preventDefault();
    rememberRoom();
  }
  function toggleDirectory() {
    directory = !directory;
    const url = new URL(location.href);
    if (directory) url.searchParams.set('view', 'rooms');
    else url.searchParams.delete('view');
    history.replaceState(history.state, '', url);
  }
</script>

{#snippet scenery(composition: 'welcome' | 'room', action?: Snippet)}
  {#await import('#lib/ui/ConcertScenery.svelte')}
    {#if action}<div class="scene-fallback">{@render action()}</div>{/if}
  {:then { default: ConcertScenery }}
    <ConcertScenery {composition} {action} />
  {:catch}
    {#if action}<div class="scene-fallback">{@render action()}</div>{/if}
  {/await}
{/snippet}

<svelte:head>
  <title>
    {room
      ? `${room.current?.title ?? room.name} · ${room.current ? room.name : 'Afterparty'}`
      : `${opening ? sharedTitle : startTitle} · Afterparty`}
  </title>
  <meta name="description" content={sharedText} />
  <meta property="og:title" content={sharedTitle} />
  <meta property="og:description" content={sharedText} />
  <meta name="robots" content="noindex, nofollow" />
  {#if openedRoom}<link rel="preconnect" href="https://www.youtube.com" />{/if}
</svelte:head>

<a class="skip-link" href="#main">Skip to music</a>
<div
  class={[
    'app-shell app-page',
    {
      'tv-mode': tvLayout && Boolean(room),
      'theater-mode': theater && !directory && !tv && Boolean(room?.current),
    },
  ]}
>
  {#if room?.current && !directory}<Ambience image={room.current.image} />{/if}
  <AppHeader
    active={directory ? 'rooms' : 'music'}
    roomCode={room?.code}
    onMusic={goListening}
    onRooms={toggleDirectory}
    onHome={goHome}
    hidden={tvLayout}
  />

  <div class="workspace">
    <main class={['app-main', { 'directory-open': directory }]} id="main">
      {#if directory}
        <div class="directory-panel">
          <RoomDirectory
            busy={view.busy || view.connection === 'connecting'}
            onJoin={async (code) => {
              if (await client?.join(code)) rememberRoom();
            }}
            onCreate={() => {
              directory = false;
              leave();
            }}
          />
        </div>
      {/if}
      {#if !room && !directory && opening}
        <PageToolbar title="Opening the room" description="Finding the music and the queue." />
        <div class="opening-room" role="status">
          <div class="record" aria-hidden="true"><span>ap<span class="red">.</span></span></div>
          <p>Joining your people…</p>
          <!-- Leaving while a one-time host invitation is accepted would use it up. -->
          <button class="button secondary" disabled={view.busy || !ready} onclick={leave}>
            Back to start
          </button>
        </div>
      {:else if !room && !directory}
        <PageToolbar title="Music" description="Create a listening room or join your people." />
        <section class="welcome">
          <div class="welcome-hero">
            <div class="welcome-copy">
              <p class="welcome-statement">
                Good music needs <span class="together">good company</span><span class="red">
                  .
                </span>
              </p>
              <p class="intro">
                Play music and video together. One room, one shared soundtrack. No account needed.
              </p>
            </div>
            <div class="welcome-stage">
              {#if welcomeScene}{@render scenery('welcome')}{/if}
            </div>
            <div class="room-forms">
              <form
                onsubmit={(event) => {
                  event.preventDefault();
                  void create();
                }}
              >
                <h2>Start something good</h2>
                <p>Create a private room and invite your people.</p>
                <label for="room-name">Room name</label><input
                  id="room-name"
                  bind:value={roomName}
                  placeholder="The listening room"
                  maxlength="48"
                  autocomplete="off"
                  enterkeyhint="go"
                />
                <label class="checkbox-label">
                  <input type="checkbox" bind:checked={publicRoom} /> List this room in Open rooms
                </label>
                <button
                  class="button primary"
                  disabled={!client || view.busy || view.connection === 'connecting'}
                >
                  {publicRoom ? 'Create public room' : 'Create private room'}
                  <Icon name="arrow" />
                </button>
              </form>
              <form
                onsubmit={(event) => {
                  event.preventDefault();
                  void join();
                }}
              >
                <h2>Already invited?</h2>
                <p>Enter the code your friend shared to listen along.</p>
                <label for="room-code">Room code</label><input
                  id="room-code"
                  bind:value={roomCode}
                  placeholder="8-character code"
                  maxlength="8"
                  minlength="8"
                  required
                  autocomplete="off"
                  autocapitalize="characters"
                  spellcheck="false"
                  enterkeyhint="go"
                />
                <button
                  class="button secondary"
                  disabled={!client || view.busy || view.connection === 'connecting'}
                >
                  Join room <Icon name="arrow" />
                </button>
              </form>
            </div>
            <div class="welcome-shelf">
              {#if welcomeScene}
                {#await import('#lib/library/FestivalShelf.svelte') then { default: FestivalShelf }}
                  <FestivalShelf
                    busy={!client || view.busy || view.connection === 'connecting'}
                    onStart={startSet}
                  />
                {:catch}
                  <!-- The forms above work without it. -->
                {/await}
              {/if}
            </div>
          </div>
        </section>
      {:else if room}
        {#snippet roomPageActions()}
          <div class="room-actions">
            {#if room.current && !tv && !directory}<TheaterToggle
                bind:active={theater}
                controls="room-player"
              />{/if}
            <TvModeActions
              active={tv}
              onToggle={toggleTV}
              onVideoOnly={player ? () => void player?.toggleFullscreen() : undefined}
            />
            <button class="button secondary" onclick={leave}>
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
        <div class="room-heading">
          <PageToolbar title={room.name} actions={roomPageActions} compact={tv} />
        </div>
        <div class="room-share">
          {#key room.code}<RoomSharing
              code={room.code}
              {tv}
              bind:expanded={invitationExpanded}
              showToggle={false}
              id="room-invitation"
            />{/key}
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
          {#if tvLayout}{#key room.code}<ReactionBar
                {room}
                subscribe={client?.onReaction}
                tv
              />{/key}{/if}
        </div>
        {#snippet roomControls()}
          <section class="room-settings" aria-labelledby="settings-title">
            <h2 id="settings-title">Make it your room</h2>
            <label for="display-name">Your display name</label>
            <input
              id="display-name"
              maxlength="32"
              bind:value={displayName}
              oninput={() => browserStorage.set('afterparty-display-name', displayName)}
              placeholder="Guest"
            />
            {#if room.isHost}
              <label class="checkbox-label">
                <input
                  type="checkbox"
                  checked={room.radio !== false}
                  disabled={view.busy || view.connection !== 'connected'}
                  onchange={(event) => {
                    void client?.action('radio', { enabled: event.currentTarget.checked });
                  }}
                /> Keep the music going with radio
              </label>
              <p class="permission-note">
                Radio skips declared AI, vlogs and song recreations. Matching music videos are
                preferred when available.
              </p>
              <label class="checkbox-label">
                <input
                  type="checkbox"
                  checked={room.approvalRequired === true}
                  disabled={view.busy || view.connection !== 'connected'}
                  onchange={(event) => {
                    void client?.action('approval', {
                      enabled: event.currentTarget.checked,
                    });
                  }}
                /> Approve guest requests
              </label>
              <label class="checkbox-label">
                <input
                  type="checkbox"
                  checked={room.voteOrder === true}
                  disabled={view.busy || view.connection !== 'connected'}
                  onchange={(event) => {
                    void client?.action('vote-order', {
                      enabled: event.currentTarget.checked,
                    });
                  }}
                /> Play the songs with most votes first
              </label>
              {#if room.isOwner}<label class="checkbox-label">
                  <input
                    type="checkbox"
                    checked={room.isPublic === true}
                    disabled={view.busy || view.connection !== 'connected'}
                    onchange={(event) => {
                      void client?.setVisibility(event.currentTarget.checked);
                    }}
                  /> List this room in Open rooms
                </label>{/if}
              <div class="room-actions">
                <button
                  class="button secondary"
                  disabled={view.busy || !room.queue.length || view.connection !== 'connected'}
                  onclick={() => {
                    if (confirm('Clear the upcoming queue?')) void client?.action('clear');
                  }}
                >
                  Clear queue
                </button>
                <button
                  class="button secondary"
                  disabled={view.busy || view.connection !== 'connected'}
                  onclick={() => {
                    void client?.action('undo');
                  }}
                >
                  Undo queue change
                </button>
              </div>
              {#if room.requests?.length}<h3>Guest requests</h3>
                <ul class="search-results">
                  {#each room.requests as video (video.id)}<li>
                      <div class="track-info">
                        <strong>{video.title}</strong><span>
                          {video.requestedBy ?? video.artist}
                        </span>
                      </div>
                      <button
                        class="button secondary"
                        disabled={view.busy || view.connection !== 'connected'}
                        onclick={() => {
                          void client?.action('approve', { videoId: video.id });
                        }}
                      >
                        Approve
                      </button><button
                        class="button secondary"
                        disabled={view.busy || view.connection !== 'connected'}
                        onclick={() => {
                          void client?.action('reject', { videoId: video.id });
                        }}
                      >
                        Reject
                      </button>
                    </li>{/each}
                </ul>{/if}
            {:else}
              <p class="permission-note">
                The host manages the room. Vote for the next track in the queue or request a skip.
              </p>
              <button
                class="button secondary"
                disabled={view.busy || !room.current || view.connection !== 'connected'}
                onclick={() => {
                  void client?.action('skip-vote');
                }}
              >
                Vote to skip ({room.skipVotes ?? 0})
              </button>
              {#if room.approvalRequired}<p class="permission-note">
                  Your song requests need host approval.
                </p>{/if}
            {/if}
            {#if room.isOwner}
              <h3>Share hosting</h3>
              <p class="permission-note">
                One-use invitations grant room controls. An ownership transfer gives the recipient
                full ownership when accepted.
              </p>
              <div class="room-actions">
                <button
                  class="button secondary"
                  disabled={view.busy || view.connection !== 'connected'}
                  onclick={() => {
                    void invite('cohost');
                  }}
                >
                  Invite a co-host
                </button><button
                  class="button secondary"
                  disabled={view.busy || view.connection !== 'connected'}
                  onclick={() => {
                    if (confirm('Create a link that transfers room ownership when accepted?'))
                      void invite('transfer');
                  }}
                >
                  Transfer ownership
                </button><button
                  class="button secondary"
                  disabled={view.busy || view.connection !== 'connected'}
                  onclick={() => {
                    if (confirm('Revoke all co-host access and pending invitations?')) {
                      invitationLink = '';
                      void client?.revokeHosts();
                    }
                  }}
                >
                  Revoke shared access
                </button>
              </div>
              {#if invitationLink}<label for="invitation-link">Private invitation link</label><input
                  id="invitation-link"
                  readonly
                  value={invitationLink}
                  onclick={(event) => event.currentTarget.select()}
                />
                <p role="status">
                  {invitationError ||
                    'Invitation copied. Share privately with the intended person.'}
                </p>{/if}
            {/if}
          </section>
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
                    {#if !room.isHost}<p class="permission-note">
                        The host controls playback. Everyone can add to the queue.
                      </p>{/if}
                  </div>{/if}
              {/snippet}
              {#key room.code}<RoomAudio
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
                />{/key}
            {:else}
              {#snippet firstSongAction()}
                <button class="button primary" onclick={() => void findMusic()}>
                  <Icon name="search" />Choose a song
                </button>
              {/snippet}
              <div class="empty-stage">
                <h2 class="sr-only">Every great night starts with one song.</h2>
                <div class="empty-stage-scene">{@render scenery('room', firstSongAction)}</div>
              </div>
              <details class="room-settings-empty">
                <summary>Room settings</summary>{@render roomControls()}
              </details>
            {/if}
            {#if !tvLayout}{#key room.code}<ReactionBar
                  {room}
                  subscribe={client?.onReaction}
                />{/key}{/if}
            <div class="player-extras">
              {#key room.code}<RoomSocial {room} />{/key}
            </div>
          </section>
          <div class="room-side" id="room-workspace">
            {#key room.code}<MusicWorkspace
                bind:active={panel}
                searchInputId="search"
                queueCount={room.queue.length}
              >
                {#snippet search()}
                  <section class="discovery" aria-labelledby="discover-title">
                    <div class="section-heading">
                      <div>
                        <p class="eyebrow red">PASS THE AUX</p>
                        <h2 id="discover-title">What’s the next track?</h2>
                      </div>
                    </div>
                    <form
                      class="search-form"
                      role="search"
                      onsubmit={(event) => {
                        event.preventDefault();
                        void client?.search(query);
                      }}
                    >
                      <label class="sr-only" for="search">Search songs or artists</label><Icon
                        name="search"
                      /><input
                        id="search"
                        bind:value={query}
                        oninput={() => client?.cancelSearch()}
                        placeholder="A song, an artist, a whole mood…"
                        required
                        maxlength="120"
                        autocomplete="off"
                      /><button class="button primary" disabled={view.searching}>
                        {view.searching ? 'Searching…' : 'Find music'}
                      </button>
                    </form>
                    {#if view.searchError}
                      <div role="alert" class="search-summary">{view.searchError}</div>
                    {:else}<div role="status" class="search-summary">
                        {#if view.searching}Looking for your soundtrack…{:else if view.searchIncomplete && !view.results.length}No
                          results could be verified yet. Search again to retry.{:else if view.query}{view
                            .results.length
                            ? `${view.results.length} results for “${view.query}”`
                            : `No songs found for “${view.query}”. Try an artist or a different title.`}{:else}Search
                          YouTube and add a track to the shared queue.{/if}
                        {#if view.searchIncomplete && !view.searching && view.results.length}
                          Showing a partial list. Search again for more.{/if}
                      </div>{/if}
                    {#if view.results.length}<ul class="search-results">
                        {#each view.results as video, index (`${video.id}:${index}`)}<li>
                            <TrackThumbnail image={video.image} />
                            <div class="track-info">
                              <strong>{video.title}</strong><span>{video.artist}</span>
                            </div>
                            <span class="duration">
                              {video.live ? 'LIVE' : time(video.duration)}
                            </span><button
                              class="icon-button add-track"
                              aria-label={`Add ${video.title} to queue`}
                              disabled={view.busy ||
                                view.connection !== 'connected' ||
                                video.embeddable === false}
                              onclick={() => {
                                void client?.add(video.id);
                              }}
                            >
                              <Icon name="add" />
                            </button>
                          </li>{/each}
                      </ul>{/if}
                  </section>
                {/snippet}
                {#snippet upNext(starters)}
                  <RoomQueue
                    {room}
                    {client}
                    {starters}
                    disabled={view.busy || view.connection !== 'connected'}
                  />
                {/snippet}
                {#snippet library()}
                  {#key room.code}
                    {#await import('#lib/library/MusicLibrary.svelte')}
                      <p class="search-summary" role="status">Opening your library…</p>
                    {:then { default: MusicLibrary }}
                      <MusicLibrary
                        tracks={[...(room.current ? [room.current] : []), ...room.queue]}
                        history={room.history ?? []}
                        capacity={roomQueueCapacity(room.queue.length, room.requests?.length)}
                        pendingIds={room.requests?.map((video) => video.id) ?? []}
                        busy={view.busy || importing || view.connection !== 'connected'}
                        onAdd={addTracks}
                      />
                    {:catch}
                      <div class="error-message" role="alert">
                        <p>
                          The library could not load. Check your connection and reload the page.
                        </p>
                        <button class="button secondary" onclick={() => location.reload()}>
                          Reload page
                        </button>
                      </div>
                    {/await}
                  {/key}
                {/snippet}
              </MusicWorkspace>{/key}
          </div>
        </div>
      {/if}
      {#if waitingSet && room && view.connection === 'connected'}<div
          class="error-message"
          role="alert"
        >
          <span>{waitingSet.artist} could not be added yet. {view.error}</span><button
            class="button secondary"
            disabled={view.busy || importing}
            onclick={() => waitingSet && void addSet(waitingSet)}
          >
            Add the set again
          </button><button class="button secondary" onclick={() => (waiting = undefined)}>
            Dismiss
          </button>
        </div>{:else if view.error}<div class="error-message" role="alert">
          <span>{view.error}</span>{#if room}<button
              class="button secondary"
              onclick={() => {
                void client?.refresh();
              }}
              disabled={view.busy}
            >
              {view.connection === 'connected'
                ? 'Refresh room'
                : view.busy && view.connection === 'connecting'
                  ? 'Reconnecting…'
                  : 'Reconnect'}
            </button>{/if}
        </div>{/if}
    </main>
    {#if room && !directory && !tv}
      <nav class="mobile-music-nav" aria-label="Quick music navigation">
        <button aria-label="Go to player" onclick={() => void openMusic('player')}>
          <Icon name="play" size={18} />Player
        </button>
        <button
          class={{ chosen: panel === 'discover' }}
          aria-label="Open search"
          onclick={() => void openMusic('discover')}
        >
          <Icon name="search" size={18} />Search
        </button>
        <button
          class={{ chosen: panel === 'queue' }}
          aria-label="Open queue"
          onclick={() => void openMusic('queue')}
        >
          <Icon name="music" size={18} />Queue
        </button>
        <button
          class={{ chosen: panel === 'library' }}
          aria-label="Open library"
          onclick={() => void openMusic('library')}
        >
          <Icon name="headphones" size={18} />Library
        </button>
      </nav>
    {/if}
    <AppFooter hidden={tvLayout} />
  </div>
</div>

<style>
  .directory-open > :global(:not(.directory-panel)) {
    display: none;
  }

  .opening-room .record {
    color: var(--text);
  }
  .opening-room {
    min-height: min(56vh, 620px);
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 18px;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--muted);
  }
  .welcome {
    max-width: none;
    padding-top: 0;
  }
  /* The forms and the stage share one row, so their edges line up. */
  .welcome-hero {
    display: grid;
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
    column-gap: 24px;
    row-gap: clamp(24px, 2.2vw, 56px);
  }
  .welcome-copy {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    justify-content: space-between;
    gap: 20px 48px;
  }
  .welcome-statement {
    font-size: clamp(52px, 4.9vw, 150px);
    font-weight: 750;
    line-height: 1.02;
    letter-spacing: -0.065em;
  }
  .together {
    white-space: nowrap;
  }
  .welcome .intro {
    max-width: none;
    font-size: clamp(17px, 1.25vw, 30px);
    line-height: 1.55;
  }
  .welcome-stage {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    border: 1px solid #38252f;
    border-radius: var(--panel-radius);
    background: radial-gradient(ellipse at 50% 50%, #33101e 0%, #110e15 50%, #0d0d10 85%);
    overflow: hidden;
    aspect-ratio: 16 / 9;
    place-self: stretch;
  }
  .room-forms {
    grid-column: 1;
    grid-row: 2;
    max-width: none;
    margin: 0;
    gap: 14px;
  }
  .room-forms > form {
    display: flex;
    flex-direction: column;
    padding: var(--panel-space);
    border-radius: var(--panel-radius);
    background: linear-gradient(150deg, #19181e, #111216);
  }
  .room-forms h2 {
    font-size: var(--panel-title);
  }
  .room-forms p {
    font-size: var(--body-size);
  }
  .room-forms label {
    margin-top: 20px;
    font-size: clamp(13px, 0.6vw, 18px);
  }
  .room-forms input:not([type='checkbox']) {
    height: var(--control-height);
    font-size: clamp(16px, 0.7vw, 22px);
  }
  .room-forms .button {
    min-height: var(--control-height);
    margin-top: auto;
    font-size: var(--control-font);
  }
  .room-forms .checkbox-label {
    margin-block: 14px 18px;
    font-size: clamp(12px, 0.55vw, 17px);
    line-height: 1.5;
    min-height: 36px;
  }
  .welcome-shelf {
    grid-column: 1 / -1;
    min-width: 0;
    padding-top: clamp(8px, 0.6vw, 20px);
  }
  @media (max-width: 1100px) {
    .welcome-hero {
      grid-template-columns: minmax(0, 1fr);
    }
    .welcome-stage {
      grid-row: 4;
    }
  }
  @media (max-width: 650px) {
    .welcome-hero {
      gap: 20px;
    }
    .welcome-copy {
      gap: 10px;
    }
    .welcome-statement {
      font-size: clamp(34px, 10.6vw, 56px);
      letter-spacing: -0.055em;
    }
    .welcome .intro {
      max-width: none;
      font-size: 15px;
    }
    .room-forms {
      grid-template-columns: 1fr;
      gap: 16px;
    }
    .room-forms > form + form .button {
      margin-top: 18px;
    }
  }
  .next-track {
    flex-shrink: 0;
  }
  .app-shell {
    isolation: isolate;
    background: var(--app-background);
  }
  .workspace {
    width: 100%;
    flex: 1;
    display: flex;
    flex-direction: column;
  }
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
  .scene-fallback {
    aspect-ratio: 16 / 9;
    display: grid;
    place-items: center;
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
  .playback-footer .permission-note {
    order: 2;
    width: 100%;
    margin: 0;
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
  .room-settings {
    border: 0;
    border-radius: 0;
    background: transparent;
    padding: 22px 0 0;
    display: grid;
    gap: 14px;
    border-top: 1px solid var(--line);
  }
  .room-settings > label:not(.checkbox-label) {
    font-size: 13px;
    color: var(--muted);
    margin-bottom: -6px;
  }
  .room-settings > input {
    width: 100%;
    min-height: 48px;
    border-radius: 10px;
    font-size: 16px;
  }
  .room-settings h3 {
    font-size: 15px;
    margin-top: 12px;
  }
  .room-settings .permission-note {
    font-size: 13px;
    line-height: 1.65;
  }
  .room-settings h2 {
    font-size: 18px;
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
  .now-playing:has(:global(.fullscreen-fallback)) {
    z-index: 1000;
  }
  /* A TV shows the music. The settings are one press away, outside TV mode. */
  .tv-mode {
    --tv-control-space: clamp(262px, 13.65vw, 524px);
  }
  .tv-mode :global(.player-status) {
    background: transparent;
    padding-inline: 0;
  }
  .tv-mode :global(.local-sync),
  .tv-mode :global(.control-scope),
  .tv-mode .room-side,
  .tv-mode .player-extras,
  .tv-mode .room-settings-empty {
    display: none;
  }
  .tv-mode .workspace {
    max-width: none;
  }
  .tv-mode .now-playing {
    position: static;
    overflow: visible;
    border: 0;
    background: transparent;
  }
  .tv-mode .playback-footer {
    padding: 8px 0;
    /* The progress line must fit in the height the video leaves. */
    row-gap: 4px;
  }
  .mobile-music-nav {
    display: none;
  }
  #room-player,
  #room-workspace {
    scroll-margin-top: 16px;
  }
  @media (max-width: 900px) {
    .workspace:has(.mobile-music-nav) {
      padding-bottom: calc(74px + env(safe-area-inset-bottom));
    }
    .mobile-music-nav {
      position: fixed;
      bottom: 0;
      left: 0;
      right: 0;
      z-index: 30;
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      border-top: 1px solid var(--line);
      background: #111113;
      padding: 6px 12px calc(6px + env(safe-area-inset-bottom));
    }
    .mobile-music-nav button {
      min-height: 56px;
      border: 0;
      background: transparent;
      color: var(--muted);
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      border-radius: 8px;
    }
    .mobile-music-nav button.chosen {
      color: var(--text);
      background: #222227;
      box-shadow: inset 0 2px var(--red);
    }
    .room-heading .room-actions {
      gap: 8px;
    }
    .room-heading .room-actions .invite {
      padding-inline: 12px;
      gap: 8px;
    }
    .listening-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .room-side {
      position: static;
      max-height: none;
      overflow: visible;
    }
  }
  .tv-mode {
    grid-template-columns: 1fr;
  }
  .tv-mode main {
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--tv-sidebar);
    gap: var(--tv-gap);
    padding: var(--tv-space);
  }
  .tv-mode .room-heading {
    grid-column: 1 / -1;
    margin: 0;
  }
  .tv-mode .room-share {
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
  .tv-mode .listening-grid {
    grid-column: 1;
    grid-row: 2;
    display: block;
  }
  .tv-mode :global(.playback-diagnostics) {
    display: none;
  }
  .tv-mode .section-heading,
  .tv-mode .playback-footer .permission-note {
    display: none;
  }
  .tv-mode .track-meta p {
    margin: 0;
    font-size: var(--tv-body);
    line-height: 1.45;
  }
  .tv-mode .track-meta {
    margin: 0;
    padding: 0;
  }
  .tv-mode .track-meta h2 {
    font-size: var(--tv-track);
    margin: 0;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .tv-mode :global(.audio-stage:not(.fullscreen)) {
    width: min(100%, calc((100dvh - var(--tv-control-space)) * 16 / 9));
    margin-inline: auto;
  }
  @media (max-width: 700px) {
    .tv-mode main {
      display: block;
      padding: 16px;
    }
    .tv-mode .room-share {
      margin-block: 16px;
    }
    .tv-next {
      display: none;
    }
    .tv-mode .listening-grid {
      margin-bottom: 20px;
    }
    .tv-mode :global(.audio-stage:not(.fullscreen)) {
      width: 100%;
    }
  }
</style>
