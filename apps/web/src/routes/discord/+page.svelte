<script lang="ts">
  import AppHeader from '#lib/ui/AppHeader.svelte';
  import AppFooter from '#lib/ui/AppFooter.svelte';
  import PageToolbar from '#lib/ui/PageToolbar.svelte';
  import TheaterToggle from '#lib/ui/TheaterToggle.svelte';
  import TvModeActions from '#lib/ui/TvModeActions.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import QueueTrack from '#lib/ui/QueueTrack.svelte';
  import SongProgress from '#lib/rooms/SongProgress.svelte';
  import { queueKeys } from '#lib/rooms/queue-keys.ts';
  import { queueTime } from '#lib/rooms/queue-time.ts';
  import { roomQueueCapacity } from '../../../../../services/core/src/protocol.ts';
  import { onMount, tick as afterRender } from 'svelte';
  import { closeAddress, followAddress, openAddress } from '#lib/ui/address.ts';
  import { page } from '$app/state';
  import { createDiscordClient, type ConcertView } from '#lib/concert/discord-client.ts';
  import { request } from '../../../../../lib/browser-api.ts';
  import { time } from '../../../../../lib/types.ts';
  import SettingGroup from '#lib/ui/SettingGroup.svelte';
  import Ambience from '#lib/ui/Ambience.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import RoomAudio from '#lib/rooms/RoomAudio.svelte';
  import DeviceSettings from '#lib/rooms/DeviceSettings.svelte';
  import TvUpNext from '#lib/rooms/TvUpNext.svelte';
  import ReactionBar from '#lib/social/ReactionBar.svelte';
  import ReactionSky from '#lib/social/ReactionSky.svelte';
  import RoomSocial from '#lib/social/RoomSocial.svelte';
  import RoomSharing from '#lib/rooms/RoomSharing.svelte';
  import MusicWorkspace, { type WorkspaceTab } from '#lib/ui/MusicWorkspace.svelte';

  let client = $state<ReturnType<typeof createDiscordClient>>();
  let view = $state<ConcertView>({
    guildId: undefined,
    state: null,
    queue: null,
    connected: false,
    loading: true,
    busy: false,
    error: '',
    notice: '',
    audioRoom: null,
    audioLive: false,
    audioPhase: 'Connecting shared clock…',
    adding: false,
    searching: false,
    searchIncomplete: false,
    query: '',
    results: [],
    history: [],
  });
  let panel = $state<WorkspaceTab>('queue');
  let query = $state(''),
    resultPage = $state(0);
  const shownResults = $derived(view.results.slice(resultPage * 10, (resultPage + 1) * 10));
  const resultPages = $derived(Math.max(1, Math.ceil(view.results.length / 10)));
  let inviting = $state(false);
  let inviteButton = $state<HTMLButtonElement>();
  let theater = $state(false);
  let tick = $state(0);
  let tv = $state(false);
  let player = $state<RoomAudio>();
  let sky = $state<ReactionSky>();
  let playerFailed = $state(false);
  function toggleTV() {
    tv = !tv;
    inviting = false;
    if (tv) void openAddress((url) => url.searchParams.set('tv', '1'));
    else void closeAddress((url) => url.searchParams.delete('tv'));
  }
  const target = $derived.by(() => {
    void tick;
    void view.audioRoom;
    void view.connected;
    return client?.playback() ?? { position: 0, playing: false, stale: true, startsIn: 0 };
  });
  // After Back from another page, the router keeps the address of a view beside its own.
  const opened = (page.shallow?.url ?? page.url).searchParams;
  let guildId = $state('');
  /** A festival set that somebody chose to play in Discord. */
  let chosenSet = $state(/^[\w-]{11}$/.exec(opened.get('set') ?? '')?.[0] ?? '');
  /** A link or a choice named the server, so its concert comes before the form. */
  let chosen = $state(/^\d{14,22}$/.test(opened.get('guildId') ?? ''));
  let choosing = $state(false);
  let changeServer = $state<HTMLButtonElement>();
  let guilds = $state<Array<{ id: string; name: string; installed: boolean }>>([]);
  const concert = $derived(view.state);
  const shownPosition = $derived(view.audioLive ? target.position : (concert?.position ?? 0));
  const tvLayout = $derived(tv && Boolean(concert?.current));
  const canChange = $derived(chosen && (view.loading || Boolean(concert)));
  const queue = $derived(view.queue?.state.queue ?? concert?.queue ?? []);
  const queueTotal = $derived(queueTime(queue));
  const rowKeys = $derived(queueKeys(queue));
  const online = $derived(view.connected && concert?.online === true);
  const canManage = $derived(view.queue?.canManage === true);
  const browserPlayerAvailable = $derived(
    Boolean(
      view.audioRoom?.current &&
      view.audioLive &&
      view.audioRoom.current.embeddable !== false &&
      (view.audioRoom.current.source ?? 'youtube') === 'youtube',
    ),
  );
  const controlsUnavailable = $derived(
    !view.connected ||
      !view.guildId ||
      !concert?.online ||
      !concert?.ready ||
      !concert?.connected ||
      !concert?.current ||
      !concert?.playbackKey,
  );
  const controlsDisabled = $derived(view.busy || controlsUnavailable);
  onMount(() => {
    tv = new URL(location.href).searchParams.get('tv') === '1';
    const unfollow = followAddress((url) => {
      inviting = false;
      tv = url.searchParams.get('tv') === '1';
      chosenSet = /^[\w-]{11}$/.exec(url.searchParams.get('set') ?? '')?.[0] ?? '';
    });
    client = createDiscordClient();
    const unsubscribe = client.subscribe((value) => {
      if (value.guildId !== view.guildId) inviting = false;
      if (value.loading || value.guildId !== view.guildId) {
        playerFailed = false;
        panel = 'queue';
        query = '';
        resultPage = 0;
      }
      view = value;
    });
    const controller = new AbortController();
    guildId = new URL(location.href).searchParams.get('guildId') ?? '';
    void client.connect(guildId || undefined);
    const ticker = setInterval(() => {
      tick++;
    }, 250);
    void request<{ guilds: typeof guilds }>('/api/admin/guilds', { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) guilds = result.guilds.filter((guild) => guild.installed);
      })
      .catch(() => {
        /* Public concerts do not require a Discord session. */
      });
    return () => {
      clearInterval(ticker);
      controller.abort();
      unfollow();
      unsubscribe();
      client?.destroy();
    };
  });
  function closeInvitation() {
    inviting = false;
    inviteButton?.focus();
  }
  async function selectServer() {
    // The form stays until a choice succeeds, whatever the page shows meanwhile.
    choosing = true;
    if (await client?.connect(guildId || undefined)) {
      chosen = Boolean(guildId);
      choosing = false;
      void afterRender().then(() => changeServer?.focus());
      const url = new URL(location.href);
      if (view.guildId) url.searchParams.set('guildId', view.guildId);
      else url.searchParams.delete('guildId');
      history.replaceState(history.state, '', url);
    }
  }
  async function addTracks(ids: readonly string[], rethrow = false) {
    try {
      await client?.append(ids);
    } catch (error) {
      if (rethrow) throw error;
    }
  }
</script>

<svelte:head>
  <title>Discord concerts · Afterparty</title>
  <meta
    name="description"
    content="Follow the public concert queue on your Discord server with Afterparty."
  />
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<a class="skip-link" href="#concert">Skip to concert</a>
<div
  class={[
    'concert-shell app-page',
    {
      'tv-mode': tvLayout,
      'theater-mode': theater && !tvLayout,
      'video-light': Boolean(concert?.current),
    },
  ]}
>
  {#if concert?.current}
    <Ambience video={concert.current} position={shownPosition} playing={target.playing} />
    <ReactionSky bind:this={sky} subscribe={client?.onReaction} />
  {/if}
  <AppHeader active="concerts" guildId={view.guildId} hidden={tvLayout} />
  <main class="app-main" id="concert">
    {#snippet nextTrack()}
      <button
        class="button secondary next-track"
        aria-label="Next track"
        disabled={controlsDisabled}
        onclick={() => {
          void client?.control('skip');
        }}
      >
        <Icon name="next" /><span>Next track</span>
      </button>
    {/snippet}
    {#snippet concertPageActions()}
      {#if tvLayout}{@render nextTrack()}{/if}
      {#if concert?.current && !tv}<TheaterToggle
          bind:active={theater}
          controls="concert-player"
        />{/if}
      {#if view.guildId && (concert?.current || tv)}<TvModeActions
          active={tv}
          resting={!(concert?.current && concert.playing)}
          onToggle={toggleTV}
          onVideoOnly={player ? () => void player?.toggleFullscreen() : undefined}
        />{/if}
      {#if canChange && !tv}<button
          class="button secondary"
          bind:this={changeServer}
          aria-expanded={choosing}
          onclick={() => {
            choosing = !choosing;
            if (choosing)
              void afterRender().then(() => document.getElementById('concert-server')?.focus());
          }}
        >
          Change server
        </button>{/if}
      {#if concert?.current && !tv}<button
          class="button primary"
          bind:this={inviteButton}
          aria-expanded={inviting}
          aria-controls="concert-invitation"
          onclick={() => (inviting = !inviting)}
        >
          <span>Invite <span class="phone-hidden">friends</span></span>
        </button>{/if}
    {/snippet}
    {#snippet liveStatus()}
      <span>
        <span class={['status-dot', { online }]}></span>
        {!online
          ? 'Offline'
          : !concert?.connected || !concert.current
            ? 'Ready in Discord'
            : concert.playing
              ? 'Live in Discord'
              : 'Paused in Discord'}
      </span>
    {/snippet}
    <PageToolbar
      title={concert?.current ? (concert.guildName ?? 'Discord concert') : 'Concerts'}
      note={concert?.current ? liveStatus : undefined}
      description={canChange
        ? undefined
        : 'One shared queue. Listen in Discord or enable synchronized video here.'}
      actions={concertPageActions}
      compact={tvLayout}
    />
    {#if choosing || !canChange}<section
        class="server-picker context-bar"
        aria-labelledby="server-heading"
      >
        <h2 id="server-heading" class="sr-only">Choose a stage</h2>
        <form
          onfocusin={() => (choosing = true)}
          onsubmit={(event) => {
            event.preventDefault();
            void selectServer();
          }}
        >
          {#if guilds.length}
            <label for="concert-server">Discord server</label>
            <select id="concert-server" bind:value={guildId}>
              <option value="">Default concert</option>
              {#each guilds as guild (guild.id)}<option value={guild.id}>
                  {guild.name}
                </option>{/each}
            </select>
          {:else}
            <label for="concert-server">Discord server ID <span>(optional)</span></label>
            <input
              id="concert-server"
              bind:value={guildId}
              inputmode="numeric"
              pattern={'[0-9]{14,22}'}
              placeholder="Default concert"
              maxlength="22"
            />
          {/if}
          <button class="button secondary" disabled={view.loading}>
            Open concert <Icon name="arrow" size={16} />
          </button>
        </form>
        <p>
          <a href="/api/auth/discord" data-sveltekit-reload>Sign in with Discord</a> to choose
          servers you manage. <a href="/api/bot/install" data-sveltekit-reload>Invite Afterparty</a>
        </p>
      </section>{/if}

    {#if chosenSet && !tvLayout && !view.loading}
      {#await import('#lib/concert/SetForConcert.svelte') then { default: SetForConcert }}
        <SetForConcert
          videoId={chosenSet}
          server={concert?.guildName}
          ready={online && Boolean(concert?.connected)}
          busy={view.busy || view.adding}
          queued={[concert?.current, ...queue, ...(view.queue?.state.requests ?? [])].some(
            (video) => video?.id === chosenSet,
          )}
          onAdd={() => addTracks([chosenSet], true)}
          onClose={() => {
            chosenSet = '';
            void closeAddress((url) => url.searchParams.delete('set'));
          }}
        />
      {:catch}<p class="error-message" role="alert">
          The set could not load. Check your connection and open the link again.
        </p>{/await}
    {/if}
    {#if view.loading}<p class="empty-stage" role="status">Connecting to the stage…</p>
    {:else}
      <section class={['concert-content', { 'tv-grid': tvLayout }]} aria-label="Concert state">
        <div class="current-track" id="concert-player">
          {#if !concert?.current}<div class="section-heading">
              <h2>{concert?.guildName ?? 'Discord concert'}</h2>
              <span class="top-status">{@render liveStatus()}</span>
            </div>{/if}
          {#if concert?.current}
            {#if browserPlayerAvailable && view.audioRoom}
              {#key view.guildId}<RoomAudio
                  bind:this={player}
                  room={view.audioRoom}
                  {theater}
                  position={target.position}
                  playing={target.playing}
                  clock={() => client?.playback() ?? target}
                  canControl={!controlsUnavailable}
                  canSeek={!controlsUnavailable && canManage}
                  controlBusy={view.busy}
                  onPlaybackError={(failed) => (playerFailed = failed)}
                  onIntent={async (intent) => {
                    if (
                      !client ||
                      view.audioRoom?.code !== intent.code ||
                      concert?.current?.id !== intent.videoId ||
                      concert.playbackKey !== intent.playbackKey ||
                      controlsDisabled
                    )
                      return false;
                    return intent.action === 'seek'
                      ? canManage
                        ? client.seek(intent.position!)
                        : false
                      : client.control(intent.action === 'play' ? 'resume' : 'pause');
                  }}
                />{/key}
            {:else}
              <div class="concert-art tv-picture">
                <img
                  src={concert.current.image}
                  alt=""
                  loading="lazy"
                  referrerpolicy="no-referrer"
                /><span class="eyebrow">{concert.playing ? 'ON AIR' : 'PAUSED'}</span>
              </div>
            {/if}
            <p class={['clock-phase', { 'sr-only': view.audioLive }]} role="status">
              {view.audioPhase}{view.audioLive
                ? ''
                : ' Video and sound start here when it is back.'}
            </p>
            <div class={['concert-playback', tvLayout ? 'tv-song' : 'song-line']}>
              <div class="track-meta">
                <h2>{concert.current.title}</h2>
                <p>{concert.current.artist}</p>
              </div>
              {#if !tvLayout}
                {#if view.audioRoom?.current && view.audioLive}<ReactionBar
                    room={view.audioRoom}
                    onReaction={(reaction) => sky?.show(reaction)}
                  />{/if}
                <div class="transport">{@render nextTrack()}</div>
              {/if}
              <div class="progress">
                <SongProgress song={concert.current} position={shownPosition} />
              </div>
            </div>
            {#if !tvLayout && (!browserPlayerAvailable || playerFailed)}
              <details class="concert-recovery">
                <summary>Discord playback controls</summary>
                <p>
                  Browser playback is unavailable. These controls manage the shared Discord concert.
                </p>
                <button
                  class="button secondary"
                  disabled={controlsDisabled}
                  onclick={() => void client?.control(concert?.playing ? 'pause' : 'resume')}
                >
                  {concert.playing ? 'Pause Discord concert' : 'Resume Discord concert'}
                </button>
                {#if canManage && view.guildId}<a
                    class="button secondary"
                    href={`/admin?guildId=${encodeURIComponent(view.guildId)}`}
                  >
                    Open DJ controls
                  </a>{/if}
              </details>
            {/if}
          {:else}
            <div class="empty-stage">
              <div class="record" aria-hidden="true"><span>ap<span class="red">.</span></span></div>
              <h2>The stage is waiting.</h2>
              <p>
                Start a concert with Afterparty in Discord.<br />The shared concert will appear
                here.
              </p>
            </div>
          {/if}
          {#if view.notice}<p class="search-summary" role="status">{view.notice}</p>{/if}
        </div>
        {#if view.guildId && tvLayout}<div class="concert-share tv-side">
            <p class="tv-name">{concert?.guildName ?? 'Discord concert'}</p>
            <RoomSharing guildId={view.guildId} tv />
            <TvUpNext {queue} />
          </div>{/if}
        <section class="concert-workspace side-panel" aria-label="Concert music tools">
          {#if inviting && view.guildId && !tvLayout}<div class="invite-panel">
              <RoomSharing
                guildId={view.guildId}
                id="concert-invitation"
                onClose={closeInvitation}
              />
            </div>{/if}
          {#if view.adding}<button
              class="button secondary"
              onclick={() => client?.cancelAdditions()}
            >
              Cancel additions
            </button>{/if}
          {#key view.guildId}<MusicWorkspace
              bind:active={panel}
              searchInputId="concert-search"
              queueCount={queue.length}
              settingsLabel="Concert"
            >
              {#snippet settings()}
                <SettingGroup title="Discord">
                  <p>
                    The controls update the shared concert in Discord. The bot must already be in a
                    voice channel.
                  </p>
                </SettingGroup>
                {#if view.audioRoom?.current && view.audioLive}
                  {#key `${view.audioRoom.guildId ?? ''}:${view.audioRoom.code}`}
                    <RoomSocial room={view.audioRoom} />
                  {/key}
                {/if}
                {#if player}<DeviceSettings {player} discord />{/if}
              {/snippet}
              {#snippet search()}
                <div class="concert-search">
                  <form
                    class="search-form"
                    role="search"
                    onsubmit={(event) => {
                      event.preventDefault();
                      resultPage = 0;
                      void client?.search(query);
                    }}
                  >
                    <label class="sr-only" for="concert-search">Search songs or artists</label>
                    <Icon name="search" />
                    <input
                      id="concert-search"
                      bind:value={query}
                      oninput={() => {
                        resultPage = 0;
                        client?.cancelSearch();
                      }}
                      minlength="2"
                      maxlength="120"
                      required
                      autocomplete="off"
                      placeholder="A song, an artist, a whole mood…"
                    />
                    <button class="button primary" disabled={view.searching}>
                      {view.searching ? 'Searching…' : 'Search music'}
                    </button>
                  </form>
                  <p class="search-summary" role="status">
                    {view.searching
                      ? 'Looking for your next concert track…'
                      : view.searchIncomplete && !view.results.length
                        ? 'No results could be verified yet. Search again to retry.'
                        : view.query
                          ? `${view.results.length} results for “${view.query}”`
                          : 'Search YouTube and add music to this server’s concert queue.'}
                    {#if view.searchIncomplete && !view.searching && view.results.length}
                      Showing a partial list. Search again for more.{/if}
                  </p>
                  {#if shownResults.length}<ul class="search-results">
                      {#each shownResults as video, index (`${video.id}:${index}`)}<li>
                          <TrackThumbnail image={video.image} />
                          <div class="track-info">
                            <strong>{video.title}</strong><span>{video.artist}</span>
                          </div>
                          <span class="duration">{video.live ? 'LIVE' : time(video.duration)}</span>
                          <button
                            class="icon-button"
                            aria-label={`Add ${video.title} to queue`}
                            disabled={view.busy ||
                              !view.connected ||
                              !concert?.online ||
                              !concert?.connected ||
                              video.embeddable === false ||
                              (video.source ?? 'youtube') !== 'youtube'}
                            onclick={() => void addTracks([video.id])}
                          >
                            <Icon name="add" />
                          </button>
                        </li>{/each}
                    </ul>{/if}
                  {#if resultPages > 1}<nav class="result-pages" aria-label="Concert search pages">
                      <button
                        class="button secondary"
                        disabled={resultPage === 0}
                        onclick={() => resultPage--}
                      >
                        Previous results
                      </button>
                      <span>Page {resultPage + 1} of {resultPages}</span>
                      <button
                        class="button secondary"
                        disabled={resultPage >= resultPages - 1}
                        onclick={() => resultPage++}
                      >
                        Next results
                      </button>
                    </nav>{/if}
                </div>
              {/snippet}
              {#snippet upNext(starters)}
                <section class="concert-queue" aria-labelledby="concert-queue-heading">
                  <div class="section-heading">
                    <h2 id="concert-queue-heading">Up next</h2>
                    <div class="queue-size">
                      {#if queueTotal}<span>{queueTotal}</span>{/if}<span class="count">
                        {queue.length}
                      </span>
                    </div>
                  </div>
                  {#if queue.length}
                    <ol class="queue-list">
                      {#each queue as video, index (rowKeys[index])}
                        <li>
                          <QueueTrack {video} {index} />
                          <div class="song-actions">
                            <button
                              class="vote-button"
                              aria-label={`Vote for ${video.title}`}
                              disabled={view.busy ||
                                !view.connected ||
                                !view.queue ||
                                !video.entryId}
                              onclick={() => {
                                void client?.queueAction('vote', { videoId: video.entryId });
                              }}
                            >
                              <Icon name="up" size={16} />{view.queue?.state.voteCounts?.[
                                video.entryId ?? ''
                              ] ?? 0}
                            </button>
                            {#if canManage}<button
                                class="icon-button"
                                aria-label={`Remove ${video.title}`}
                                disabled={view.busy || !view.connected}
                                onclick={() => {
                                  void client?.queueAction('remove', { videoId: video.entryId });
                                }}
                              >
                                <Icon name="close" size={18} />
                              </button>{/if}
                          </div>
                        </li>
                      {/each}
                    </ol>
                  {:else}<div class="empty-queue">
                      <Icon name="music" size={30} />
                      <h3>Room for the next favourite</h3>
                      {@render starters()}
                    </div>{/if}
                  {#if concert?.current && view.queue}<button
                      class="button secondary skip-vote"
                      disabled={controlsDisabled}
                      onclick={() => {
                        void client?.queueAction('skip-vote');
                      }}
                    >
                      Vote to skip · {view.queue.state.skipVotes ?? 0}
                    </button>{/if}
                  {#if canManage}
                    <div class="moderation">
                      <h3>Queue moderation</h3>
                      <button
                        class="button secondary"
                        disabled={view.busy || !view.connected}
                        onclick={() => {
                          void client?.queueAction('approval', {
                            enabled: !view.queue?.state.approvalRequired,
                          });
                        }}
                      >
                        {view.queue?.state.approvalRequired
                          ? 'Disable approval'
                          : 'Require approval'}
                      </button><button
                        class="button secondary"
                        disabled={view.busy || !view.connected}
                        onclick={() => {
                          void client?.queueAction('undo');
                        }}
                      >
                        Undo queue edit
                      </button>
                    </div>
                    {#if view.queue?.state.requests?.length}<h3 class="requests-heading">
                        Waiting for approval
                      </h3>
                      <ul class="queue-list">
                        {#each view.queue.state.requests as video (video.entryId ?? video.id)}<li>
                            <div class="track-info">
                              <strong>{video.title}</strong><span>{video.artist}</span>
                            </div>
                            <button
                              class="button secondary small"
                              disabled={view.busy || !view.connected}
                              onclick={() => {
                                void client?.queueAction('approve', { videoId: video.entryId });
                              }}
                            >
                              Approve
                            </button><button
                              class="icon-button"
                              aria-label={`Reject ${video.title}`}
                              disabled={view.busy || !view.connected}
                              onclick={() => {
                                void client?.queueAction('reject', { videoId: video.entryId });
                              }}
                            >
                              <Icon name="close" size={18} />
                            </button>
                          </li>{/each}
                      </ul>{/if}
                  {/if}
                </section>
              {/snippet}
              {#snippet library()}
                {#key view.guildId}
                  {#await import('#lib/library/MusicLibrary.svelte')}
                    <p role="status">Opening your library…</p>
                  {:then { default: MusicLibrary }}
                    <MusicLibrary
                      tracks={[...(concert?.current ? [concert.current] : []), ...queue]}
                      capacity={roomQueueCapacity(queue.length, view.queue?.state.requests?.length)}
                      pendingIds={view.queue?.state.requests?.map((video) => video.id) ?? []}
                      history={view.history}
                      busy={view.busy || !view.connected || !concert?.online || !concert?.connected}
                      onAdd={(ids) => addTracks(ids, true)}
                    />
                  {:catch}<p class="error-message" role="alert">
                      The library could not load. Check your connection and open it again.
                    </p>{/await}
                {/key}
              {/snippet}
            </MusicWorkspace>{/key}
        </section>
      </section>
    {/if}
    {#if view.error}<div class="error-message" role="alert">
        <span>{view.error}</span><button
          class="button secondary"
          disabled={view.loading || view.busy}
          onclick={() => {
            void client?.refresh();
          }}
        >
          Reconnect
        </button>
      </div>{/if}
  </main>
  <AppFooter hidden={tvLayout} />
</div>

<style>
  .concert-recovery {
    margin-top: 16px;
    padding: 16px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
  }
  .concert-recovery summary {
    cursor: pointer;
    font-weight: 650;
  }
  .concert-recovery p {
    margin: 12px 0;
    color: var(--muted);
  }
  .concert-recovery .button {
    margin: 4px 8px 4px 0;
  }
  .tv-mode .server-picker,
  .tv-mode .concert-queue {
    display: none;
  }
  .tv-mode .concert-workspace {
    display: none;
  }
  .concert-workspace {
    min-width: 0;
    max-height: calc(100dvh - 48px);
    overflow: auto;
    scrollbar-width: thin;
    scrollbar-color: #ffffff2e transparent;
    position: sticky;
    top: 24px;
  }
  .concert-search {
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    padding: clamp(18px, 1.5vw, 26px);
    background: var(--surface);
  }
  .result-pages {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    margin-bottom: 20px;
  }
  .result-pages {
    justify-content: space-between;
    font-size: 12px;
    margin-top: 18px;
  }
  .concert-shell.tv-mode {
    max-width: none;
  }
  .tv-mode .section-heading,
  .tv-mode .search-summary {
    display: none;
  }
  .tv-mode .concert-playback {
    display: block;
    margin: 0;
  }
  .tv-mode .clock-phase:not(:global(.sr-only)) {
    margin: calc(0.8 * var(--u)) 0 0;
    font-size: var(--tv-small);
    line-height: 1.2;
  }

  .clock-phase {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.6;
    margin-top: 14px;
  }
  .concert-shell {
    isolation: isolate;
    width: 100%;
    min-height: 100vh;
  }
  nav {
    display: flex;
    gap: 26px;
    font-size: 12px;
  }
  .server-picker a:hover {
    color: var(--red);
  }
  .server-picker {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 24px;
    padding: 12px 20px;
  }
  .server-picker form {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .server-picker label {
    font-size: var(--control-font);
    align-self: center;
  }
  .server-picker label span {
    color: var(--muted);
  }
  .server-picker p {
    font-size: 13px;
    line-height: 1.6;
    color: var(--muted);
  }
  .server-picker p a {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .concert-content {
    display: grid;
    grid-template-columns: minmax(0, 1.4fr) minmax(280px, 1fr);
    gap: 36px;
  }
  .concert-queue {
    border-left: 1px solid var(--line);
    padding-left: 28px;
    min-width: 0;
  }
  .current-track {
    min-width: 0;
  }
  .concert-art {
    position: relative;
    aspect-ratio: 16/9;
    overflow: hidden;
    border-radius: var(--radius);
    background: var(--surface);
  }
  .concert-art img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    opacity: 0.75;
  }
  .concert-art > span {
    position: absolute;
    bottom: 18px;
    left: 20px;
    background: #111d;
    padding: 10px;
  }
  .queue-size {
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--muted);
    font-size: 13px;
  }
  .skip-vote {
    margin-top: 16px;
  }
  .small {
    min-height: 44px;
    padding: 8px 12px;
  }
  .concert-queue .queue-list {
    max-height: 520px;
  }
  /* The buttons move below a title that would otherwise get less than 150px. */
  .concert-queue ol li {
    flex-wrap: wrap;
  }
  .concert-queue ol li :global(.track-info) {
    flex: 1 1 min(150px, calc(100% - 118px));
  }
  .song-actions {
    display: flex;
    gap: 6px;
    margin-left: auto;
  }
  .moderation {
    border-top: 1px solid var(--line);
    margin-top: 22px;
    padding-top: 20px;
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .moderation h3 {
    font-size: 12px;
    width: 100%;
    margin-bottom: 8px;
  }
  .requests-heading {
    font-size: 13px;
    margin: 26px 0 14px;
  }
  select:focus-visible {
    outline: 2px solid var(--red);
    outline-offset: 4px;
  }
  @media (max-width: 800px) {
    .concert-content {
      grid-template-columns: 1fr;
      gap: 34px;
    }
    .concert-queue {
      border-left: 0;
      padding-left: 0;
    }
    .server-picker form {
      align-items: stretch;
    }
    .server-picker label {
      width: 100%;
    }
    .server-picker input,
    .server-picker select {
      flex: 1;
      min-width: 0;
    }
    .concert-queue .queue-list {
      max-height: none;
    }
  }
  .concert-content {
    grid-template-columns: minmax(0, 1fr) clamp(340px, 28vw, 520px);
    align-items: start;
  }
  .current-track {
    position: sticky;
    top: 24px;
  }
  .current-track:has(:global(.fullscreen-fallback)) {
    z-index: 1000;
  }
  .tv-mode .current-track,
  .theater-mode .current-track {
    position: static;
  }
  .concert-workspace .concert-queue {
    border: 0;
    padding: 18px;
    border-radius: 0;
    background: transparent;
  }
  @media (max-width: 900px) {
    .concert-content {
      grid-template-columns: minmax(0, 1fr);
    }
    .concert-workspace {
      position: static;
      max-height: none;
      overflow: visible;
    }
    .current-track {
      position: static;
    }
  }
</style>
