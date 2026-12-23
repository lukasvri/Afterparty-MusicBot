<script lang="ts">
  import AppHeader from '#lib/ui/AppHeader.svelte';
  import AppNavigation from '#lib/ui/AppNavigation.svelte';
  import AppFooter from '#lib/ui/AppFooter.svelte';
  import PageToolbar from '#lib/ui/PageToolbar.svelte';
  import type { WorkspaceTab } from '#lib/ui/MusicWorkspace.svelte';
  import LazyScenery from '#lib/ui/LazyScenery.svelte';

  import { onMount } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { createRoomClient, type RoomClientState } from '#lib/rooms/room-client.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import RoomView from '#lib/rooms/RoomView.svelte';
  import RoomDirectory from '#lib/rooms/RoomDirectory.svelte';
  import RecentRooms from '#lib/rooms/RecentRooms.svelte';
  import { forgetRoom, noteRoom } from '#lib/rooms/recent-rooms.ts';
  import { closeAddress, followAddress, openAddress, replaceAddress } from '#lib/ui/address.ts';
  import { browserStorage } from '../../../../lib/browser-storage.ts';
  import { roomQueueCapacity } from '../../../../services/core/src/protocol.ts';
  import {
    EVERY_SET,
    readSetChoice,
    writeSetChoice,
    type SetChoice,
  } from '#lib/library/set-address.ts';
  import type { FestivalSet } from '#lib/library/set-search.ts';

  // The server knows from the address what is being opened, so a shared link never
  // shows the welcome page while its room loads.
  // After Back from another page, the router keeps the address of a view beside its own.
  const opened = (page.shallow?.url ?? page.url).searchParams;
  const openedRoom = opened.get('room')?.toUpperCase() ?? '';

  let client = $state<ReturnType<typeof createRoomClient>>();
  let view = $state<RoomClientState>({
    room: null,
    connection: 'idle',
    busy: false,
    retrying: false,
    coasting: false,
    error: '',
    searching: false,
    searchIncomplete: false,
    searchError: '',
    results: [],
    query: '',
    receivedAt: 0,
  });
  let roomName = $state(''),
    roomCode = $state(/^[A-Z0-9]{8}$/.test(openedRoom) ? openedRoom : '');
  let panel = $state<WorkspaceTab>('queue');
  let opening = $state(Boolean(openedRoom));
  /** A list that opens over the room, which plays on beneath it. */
  const listIn = (search: Pick<URLSearchParams, 'get'>) => {
    const view = search.get('view');
    return view === 'rooms' || view === 'sets' ? view : '';
  };
  let list = $state<'' | 'rooms' | 'sets'>(listIn(opened));
  const directory = $derived(list !== '');
  let sets = $state<SetChoice>(readSetChoice(opened));
  /** The server names the first list. Later choices change the address without asking it. */
  let setsTitle = $state<string>();
  /** Back and Forward lead to the place in the sets that somebody left. The menu does not. */
  let returned = $state(0);
  afterNavigate(({ type }) => {
    if (type === 'popstate') returned++;
  });
  let publicRoom = $state(false);
  let importing = $state(false);
  let theater = $state(false);
  let tv = $state(opened.get('tv') === '1');
  // The code on a TV leads here. The choice is only in the address, never stored.
  let remote = $state(opened.get('remote') === '1' && opened.get('tv') !== '1');
  let welcomeScene = $state(false);
  const room = $derived(view.room);
  // Decided from the address already, so a TV never flashes the menu while opening.
  const tvLayout = $derived(tv && !directory && (Boolean(room) || opening));
  // A link preview is public. It says what the link is for, never which room it opens.
  let { data } = $props();
  const startTitle = 'Your music. Your people.';
  const preview = $derived(data.preview);
  const listTitle = $derived(
    setsTitle === undefined
      ? (preview?.title ?? 'Festival sets')
      : [setsTitle, 'Festival sets'].filter(Boolean).join(' · '),
  );
  const sharedTitle = $derived(
    preview?.title ?? (openedRoom ? 'You’re invited to listen together' : startTitle),
  );
  const sharedText = $derived(
    preview?.description ??
      (openedRoom
        ? 'Open the room and hear the same song at the same moment. No account needed.'
        : 'A listening room for your people. Find a song, build a queue and listen together with Afterparty.'),
  );
  /** A press before the page works would be lost without a trace. */
  let ready = $state(false);
  let answered = false;
  // One failed read is not the end: the client keeps trying, so keep waiting too.
  function finishOpening() {
    if (!opening || !answered || (view.retrying && !view.room)) return;
    opening = false;
    welcomeScene ||= !view.room;
  }
  async function openRoom(code: string, invitation?: string) {
    opening = true;
    answered = false;
    await client?.join(code, invitation);
    answered = true;
    finishOpening();
  }
  /** Back and Forward show what the address says. The player of the same room plays on. */
  function follow({ searchParams }: URL) {
    const code = searchParams.get('room')?.toUpperCase() ?? '';
    clearTimeout(typed);
    list = listIn(searchParams);
    sets = readSetChoice(searchParams);
    returned++;
    tv = searchParams.get('tv') === '1';
    if (code === room?.code) return;
    if (room || opening) closeRoom();
    if (!code) return;
    setRemote(searchParams.get('remote') === '1' && !tv);
    void openRoom(code);
  }
  onMount(() => {
    ready = true;
    client = createRoomClient({ onEnded: (code) => forgetRoom(browserStorage, code) });
    client.setSilent(remote);
    const unsubscribe = client.subscribe((value) => {
      const changedRoom = value.room && value.room.code !== view.room?.code;
      view = value;
      if (value.room && value.connection === 'connected') noteRoom(browserStorage, value.room);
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
    const access = new URLSearchParams(initialUrl.hash.slice(1));
    const invitation = access.get('host') ?? undefined;
    const credential = access.get('access');
    if (initial && /^[A-Z0-9]{8}$/.test(initial) && credential && /^[a-f0-9]{64}$/.test(credential))
      browserStorage.set(`afterparty-host:${initial}`, credential);
    if (initialUrl.hash) {
      initialUrl.hash = '';
      history.replaceState(history.state, '', initialUrl);
    }
    if (initial) void openRoom(initial, invitation);
    const unfollow = followAddress(follow);
    return () => {
      clearTimeout(typed);
      unfollow();
      unsubscribe();
      client?.destroy();
    };
  });
  async function join(code: string) {
    setRemote(false);
    const before = room?.code;
    if (!(await client?.join(code))) return;
    // Another room opens on its music, not on its settings.
    if (panel === 'room' && room?.code !== before) panel = 'queue';
    rememberRoom();
  }
  async function create() {
    setRemote(false);
    if (await client?.create(roomName.trim() || 'The listening room', publicRoom)) {
      panel = 'discover';
      rememberRoom();
    }
  }
  // A set chosen without a room that could not be added to its new room yet.
  let waiting = $state<{ set: FestivalSet; code: string }>();
  const waitingSet = $derived(waiting && waiting.code === room?.code ? waiting.set : undefined);
  async function startSet(set: FestivalSet) {
    setRemote(false);
    if (!(await client?.create(`${set.artist} · ${set.eventName}`.slice(0, 48)))) return;
    panel = 'queue';
    rememberRoom();
    await addSet(set);
  }
  async function addSet(set: FestivalSet) {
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
    list = '';
    const { code } = view.room;
    // Coming from the start page, Back leads there again.
    const change = new URL(location.href).searchParams.has('room') ? closeAddress : openAddress;
    void change((url) => {
      leaveList(url);
      url.searchParams.set('room', code);
      if (!remote) url.searchParams.delete('remote');
    });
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
  function closeRoom() {
    opening = false;
    waiting = undefined;
    welcomeScene = true;
    tv = false;
    client?.leave();
    setRemote(false);
    panel = 'queue';
  }
  function leave() {
    list = '';
    clearTimeout(typed);
    closeRoom();
    void closeAddress((url) => (url.search = ''));
  }
  function setRemote(value: boolean) {
    remote = value;
    client?.setSilent(value);
  }
  function watchHere() {
    if (!remote) return;
    // First the others learn when this device can start, and then its player begins.
    setRemote(false);
    rememberRoom();
  }
  function toggleTV() {
    tv = !tv;
    if (tv) void openAddress((url) => url.searchParams.set('tv', '1'));
    else void closeAddress((url) => url.searchParams.delete('tv'));
  }
  function goHome(event: MouseEvent) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    leave();
  }
  function showRoom() {
    rememberRoom();
    scrollTo(0, 0);
  }
  function goListening(event: MouseEvent) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (!room) return goHome(event);
    event.preventDefault();
    showRoom();
  }
  function leaveList(url: URL) {
    clearTimeout(typed);
    url.searchParams.delete('view');
    writeSetChoice(url.searchParams, null);
  }
  function toggleList(name: 'rooms' | 'sets') {
    list = list === name ? '' : name;
    sets = EVERY_SET;
    returned = 0;
    if (!list) return void closeAddress(leaveList);
    void openAddress((url) => {
      leaveList(url);
      url.searchParams.set('view', name);
    });
    scrollTo(0, 0);
  }
  const toggleRooms = () => toggleList('rooms');
  const toggleSets = () => toggleList('sets');
  let typed: ReturnType<typeof setTimeout> | undefined;
  function chooseSets(choice: SetChoice, how: 'open' | 'close' | 'typing') {
    clearTimeout(typed);
    sets = choice;
    const change = (url: URL) => {
      if (url.searchParams.get('view') === 'sets') writeSetChoice(url.searchParams, choice);
    };
    // Browsers limit how often an address may change.
    if (how === 'typing') typed = setTimeout(() => void replaceAddress(change), 400);
    else void (how === 'open' ? openAddress : closeAddress)(change);
  }
  async function playSet(set: FestivalSet) {
    if (room) return addTracks([set.videoId]);
    await startSet(set);
    if (!room) throw new Error(view.error || 'The room could not open. Try again.');
  }
</script>

<svelte:head>
  <title>
    {room
      ? `${room.current?.title ?? room.name} · ${room.current ? room.name : 'Afterparty'}`
      : `${list === 'sets' ? listTitle : opening ? sharedTitle : startTitle} · Afterparty`}
  </title>
  <meta name="description" content={sharedText} />
  <meta property="og:title" content={sharedTitle} />
  <meta property="og:description" content={sharedText} />
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

{#snippet problems()}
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
    </div>{:else if view.coasting}<div class="error-message calm" role="status">
      <span>
        The room service is restarting. {room?.current && room.playing
          ? `The ${remote ? 'music' : 'video'} continues; controls`
          : 'Controls'} return shortly.
      </span>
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
{/snippet}

<a class="skip-link" href="#main">Skip to music</a>
<div
  class={[
    'app-shell app-page',
    {
      'tv-mode': tvLayout && Boolean(room),
      'in-room': room && !directory && !tv,
      'video-light': !directory && Boolean(room?.current),
      'theater-mode': theater && !directory && !tv && Boolean(room?.current),
    },
  ]}
>
  <AppHeader
    active={list || 'music'}
    roomCode={room?.code}
    onMusic={goListening}
    onRooms={toggleRooms}
    onSets={toggleSets}
    onHome={goHome}
    hidden={tvLayout}
  />

  <div class={['workspace', { 'with-dock': directory && room, silent: !room?.current }]}>
    <main class={['app-main', { 'directory-open': directory }]} id="main">
      {#if list === 'sets'}
        <div class="directory-panel">
          {#await import('#lib/library/SetsBrowser.svelte')}
            <PageToolbar title="Festival sets" description="Getting the line-up." />
            <div class="list-space"></div>
          {:then { default: SetsBrowser }}
            <SetsBrowser
              choice={sets}
              room={room?.name}
              busy={!client || view.busy || importing || view.connection === 'connecting'}
              capacity={room ? roomQueueCapacity(room.queue.length, room.requests?.length) : 0}
              queuedIds={room
                ? [room.current, ...room.queue].flatMap((video) => (video ? [video.id] : []))
                : []}
              pendingIds={room?.requests?.map((video) => video.id) ?? []}
              {returned}
              onChoose={chooseSets}
              onTitle={(title) => (setsTitle = title)}
              onPlay={playSet}
            />
          {:catch}<p class="error-message" role="alert">
              The sets could not load. Check your connection and open the page again.
            </p>{/await}
        </div>
      {:else if list === 'rooms'}
        <div class="directory-panel">
          <RoomDirectory
            busy={view.busy || view.connection === 'connecting'}
            onJoin={join}
            onCreate={() => {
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
        <RecentRooms
          busy={!client || view.busy || view.connection === 'connecting'}
          onReturn={(code) => void join(code)}
        />
        <section class="welcome">
          <div class="welcome-hero">
            <div class="welcome-copy">
              <h1 class="welcome-statement">
                Good music needs <span class="together">
                  good company<span class="red">.</span>
                </span>
              </h1>
              <p class="intro">Watch and listen in sync with your friends. No account needed.</p>
            </div>
            <div class="welcome-stage">
              {#if welcomeScene}<LazyScenery composition="welcome" />{/if}
            </div>
            <div class="room-forms">
              <form
                onsubmit={(event) => {
                  event.preventDefault();
                  void create();
                }}
              >
                <h2>Start something good</h2>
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
                class="join"
                onsubmit={(event) => {
                  event.preventDefault();
                  void join(roomCode);
                }}
              >
                <h2>Already invited?</h2>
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
                    onAll={toggleSets}
                  />
                {:catch}
                  <!-- The forms above work without it. -->
                {/await}
              {/if}
            </div>
            <aside class="welcome-discord" aria-labelledby="discord-title">
              <div>
                <h2 id="discord-title">Use it in Discord too</h2>
                <p>Afterparty plays in your voice channel, and everybody can watch along here.</p>
              </div>
              <a class="button secondary" href="/install">
                Add to Discord <Icon name="arrow" size={16} />
              </a>
            </aside>
          </div>
        </section>
      {:else if room}
        {#key room.code}
          <RoomView
            {room}
            {view}
            {client}
            {tv}
            {remote}
            {importing}
            docked={directory}
            bind:panel
            bind:theater
            onAdd={addTracks}
            onToggleTV={toggleTV}
            onLeave={leave}
            onWatch={watchHere}
            onBack={showRoom}
            {problems}
          >
            {#snippet elsewhere()}
              <AppNavigation
                active="music"
                roomCode={room.code}
                onMusic={goListening}
                onRooms={toggleRooms}
                onSets={toggleSets}
              />
              <AppFooter />
            {/snippet}
          </RoomView>
        {/key}
      {/if}
      {#if !room && list !== 'sets'}{@render problems()}{/if}
    </main>
    <AppFooter hidden={tvLayout} />
  </div>
</div>

<style>
  /* The room waits behind the list. Its player stays, see RoomView. */
  .directory-open > :global(:not(.directory-panel, .room-view, .error-message)) {
    display: none;
  }
  .workspace.with-dock {
    --dock-space: 356px;
    padding-bottom: calc(var(--dock-space) + env(safe-area-inset-bottom));
  }
  /* There the player is as wide as the screen, see RoomView. */
  @media (max-width: 700px) and (min-height: 501px) {
    .with-dock:not(.silent) {
      --dock-space: calc(max(200px, 56.25vw) + 72px);
    }
  }
  .with-dock.silent {
    --dock-space: 100px;
  }
  .with-dock :global(:is(a, button, input)) {
    scroll-margin-block: 24px var(--dock-space);
  }

  /* Here the player stands after the list instead of over it. */
  @media (max-width: 519px) and (max-height: 500px) {
    .workspace.with-dock {
      --dock-space: 24px;
    }
  }

  .list-space {
    min-height: 90vh;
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
  /* What to do stands beside the stage, and both end on the same line. */
  .welcome-hero {
    display: grid;
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
    column-gap: clamp(24px, 2.6vw, 72px);
    row-gap: clamp(24px, 2vw, 48px);
  }
  .welcome-copy {
    align-self: end;
  }
  .welcome-statement {
    margin: 0;
    font-size: clamp(48px, 4.7vw, 142px);
    font-weight: 750;
    line-height: 1.02;
    letter-spacing: -0.06em;
  }
  .together {
    white-space: nowrap;
  }
  .welcome .intro {
    max-width: none;
    margin-top: clamp(12px, 1.1vw, 30px);
    font-size: clamp(17px, 1.2vw, 30px);
    line-height: 1.5;
  }
  .welcome-stage {
    grid-column: 2;
    grid-row: 1 / 3;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    border: 1px solid #38252f;
    border-radius: var(--panel-radius);
    background: radial-gradient(ellipse at 50% 50%, #33101e 0%, #110e15 50%, #0d0d10 85%);
    overflow: hidden;
    aspect-ratio: 16 / 10;
    place-self: stretch;
  }
  .room-forms {
    max-width: none;
    margin: 0;
    gap: 14px;
  }
  .room-forms > form {
    display: flex;
    flex-direction: column;
    padding: var(--panel-space);
    border-top-width: 2px;
    border-radius: var(--panel-radius);
    background: linear-gradient(150deg, #19181e, #111216);
  }
  .room-forms h2,
  .welcome-discord h2 {
    font-size: var(--panel-title);
    letter-spacing: -0.035em;
    line-height: 1.25;
  }
  .room-forms label {
    margin-block: 16px 8px;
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
    margin-block: 10px 14px;
    font-size: clamp(12px, 0.55vw, 17px);
    line-height: 1.5;
    min-height: 36px;
  }
  .welcome-shelf {
    grid-column: 1 / -1;
    min-width: 0;
    padding-top: clamp(8px, 0.6vw, 20px);
  }
  .welcome-discord {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 16px 32px;
    padding: var(--panel-space) 0 0;
    border-top: 1px solid var(--line);
  }
  .welcome-discord p {
    margin-top: 6px;
    color: var(--muted);
    font-size: var(--body-size);
    line-height: 1.55;
  }
  @media (max-width: 1100px) {
    .welcome-hero {
      grid-template-columns: minmax(0, 1fr);
    }
    .welcome-stage {
      grid-column: 1;
      grid-row: 4;
      aspect-ratio: 16 / 9;
    }
  }
  /* Start and Join are both on the first screen of a phone. */
  @media (max-width: 650px) {
    .welcome-hero {
      gap: 20px;
    }
    .welcome-statement {
      font-size: clamp(32px, 10.4vw, 56px);
      letter-spacing: -0.055em;
    }
    .welcome .intro {
      margin-top: 10px;
      font-size: 15px;
    }
    .room-forms {
      grid-template-columns: 1fr;
      gap: 12px;
    }
    .room-forms > form {
      padding: 16px;
    }
    .room-forms label {
      margin-top: 10px;
    }
    .room-forms .checkbox-label {
      margin-block: 6px 8px;
    }
    .room-forms > .join {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      column-gap: 10px;
    }
    .join > :is(h2, label) {
      grid-column: 1 / -1;
    }
    .join .button {
      width: auto;
      margin: 0;
    }
    .welcome-discord .button {
      width: 100%;
      justify-content: space-between;
    }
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
  .tv-mode .workspace {
    max-width: none;
  }
  /* On a phone the room fills the screen, see RoomView. Its Room tab has the way out. */
  @media (max-width: 900px), (max-width: 960px) and (max-height: 500px) {
    .in-room > :global(.site-header),
    .in-room > .workspace > :global(.site-footer) {
      display: none;
    }
  }
</style>
