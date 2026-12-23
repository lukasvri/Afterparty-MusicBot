<script lang="ts">
  import AppHeader from '#lib/ui/AppHeader.svelte';
  import AppFooter from '#lib/ui/AppFooter.svelte';
  import PageToolbar from '#lib/ui/PageToolbar.svelte';

  import { onMount, tick as afterRender } from 'svelte';
  import { replaceState } from '$app/navigation';
  import GameAudio from '#lib/games/GameAudio.svelte';
  import VoiceGame from '#lib/games/VoiceGame.svelte';
  import YearAnswer from '#lib/games/YearAnswer.svelte';
  import YearVideo from '#lib/games/YearVideo.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { AWAKE, keepAwake } from '#lib/ui/screen-awake.ts';
  import { createGameClient, type GameScope, type GameView } from '#lib/games/game-client.ts';
  import type { createRoomClient as RoomClientFactory } from '#lib/rooms/room-client.ts';
  import {
    presetSettings,
    presetsFor,
    rankPlayers,
    sameGameConfiguration,
    settingsFor,
    validGameSettings,
  } from '#lib/games/game-experience.ts';
  import { browserStorage } from '../../../../../lib/browser-storage.ts';
  import { guessAvailability } from '../../../../../lib/guess-availability.ts';
  import type {
    GuessPublicState,
    GuessSettings,
  } from '../../../../../services/core/src/guess-game.ts';

  let mounted = $state(false),
    hosting = $state(false),
    lobbyError = $state(''),
    invited = $state(false),
    voiceGame = $state(false);
  let code = $state(''),
    guild = $state(''),
    nickname = $state(''),
    answer = $state('');
  let scope = $state<GameScope | null>(null);
  let client: ReturnType<typeof createGameClient> | undefined;
  let creatingRoom: ReturnType<typeof RoomClientFactory> | undefined;
  let view = $state<GameView>({ data: null, ready: false, busy: false, error: '', signIn: false });
  let tick = $state(0),
    dirty = $state(false),
    base = $state(0),
    category = $state('');
  let audioEnabled = $state(false),
    copied = $state(false),
    inviteUrl = $state(''),
    advanced = $state(false);
  let stageHeading = $state<HTMLHeadingElement>();
  let answerInput = $state<HTMLInputElement>();
  let previousStage = '';
  let editedFrom: Pick<GuessPublicState, 'sessionId' | 'categoryId' | 'settings'> | undefined;
  let settings = $state<GuessSettings>({
    durationSeconds: 30,
    roundCount: 5,
    maxPoints: 1000,
    minPoints: 100,
    hints: true,
    answerMode: 'title',
  });
  const game = $derived(view.data?.game),
    round = $derived(game?.round);
  const now = $derived.by(() => {
    void tick;
    return client?.clock() ?? 0;
  });
  const remaining = $derived(
    round && game
      ? Math.min(game.settings.durationSeconds, Math.max(0, (round.deadline - now) / 1000))
      : 0,
  );
  const elapsed = $derived(round ? Math.max(0, (now - round.startsAt) / 1000) : 0);
  const countdown = $derived(round ? Math.max(0, Math.ceil((round.startsAt - now) / 1000)) : 0);
  const chosenCategory = $derived(game?.categories.find((item) => item.id === category));
  const availability = $derived(
    guessAvailability(chosenCategory, settings.durationSeconds, settings.roundCount),
  );
  const choosingYear = $derived(settings.answerMode === 'year');
  /** How many videos Core has found of those this game needs. Unsaved choices are found on start. */
  const songsReady = $derived(
    choosingYear && !dirty ? Math.min(chosenCategory?.ready ?? 0, settings.roundCount) : null,
  );
  const finding = $derived(songsReady !== null && songsReady < settings.roundCount);
  const showVideo = $derived(
    Boolean(game?.round?.video && ['round', 'reveal'].includes(game.phase)),
  );
  const yearGame = $derived(game?.settings.answerMode === 'year');
  const stale = $derived(dirty && base !== game?.revision);
  const disabled = $derived(!view.ready || view.busy);
  const players = $derived(rankPlayers(game?.scoreboard ?? []));
  const self = $derived(players.find((player) => player.id === view.data?.self.participantId));
  const answered = $derived(Boolean(self?.hasAnswered));
  const winners = $derived(players.filter((player) => player.rank === 1 && player.total > 0));
  const points = $derived(
    game && round
      ? Math.max(
          game.settings.minPoints,
          Math.round(
            game.settings.maxPoints -
              (game.settings.maxPoints - game.settings.minPoints) *
                Math.min(1, elapsed / game.settings.durationSeconds),
          ),
        )
      : 0,
  );
  const lastRound = $derived(Boolean(game && game.roundNumber >= game.settings.roundCount));
  const yearFeedback = $derived.by(() => {
    const said = view.data?.self.year,
      right = round?.answer?.year;
    if (said === undefined || right === undefined) return 'You did not lock in a year.';
    const off = Math.abs(said - right);
    return off === 0
      ? `You said ${said}. Spot on.`
      : `You said ${said}. ${off} ${off === 1 ? 'year' : 'years'} off.`;
  });
  let unsubscribe: (() => void) | undefined;

  // A phone that locks itself drops out of the round. The results let it rest.
  const awake = $derived(
    game?.phase === 'lobby'
      ? game.sessionId
      : game && ['round', 'reveal'].includes(game.phase)
        ? (round?.roundId ?? '')
        : '',
  );
  const waiting = $derived(game?.phase === 'lobby');
  $effect(() => {
    if (awake) return keepAwake(waiting ? AWAKE.lobby : AWAKE.round);
  });
  $effect(() => {
    if (!game) return;
    const key = `${game.sessionId}:${game.round?.roundId ?? ''}:${game.phase}`;
    if (key !== previousStage) {
      previousStage = key;
      answer = '';
      void afterRender().then(() => stageHeading?.focus({ preventScroll: true }));
    }
  });
  function useLatest() {
    if (!game) return;
    settings = { ...game.settings };
    category = game.categoryId;
    base = game.revision;
    dirty = false;
    editedFrom = undefined;
  }
  function edit() {
    if (!dirty) {
      base = game?.revision ?? 0;
      editedFrom = game
        ? { sessionId: game.sessionId, categoryId: game.categoryId, settings: { ...game.settings } }
        : undefined;
    }
    dirty = true;
  }
  function preset(id: string) {
    const next = presetSettings(id, chosenCategory, settings);
    if (next) {
      edit();
      settings = next;
    }
  }
  function changeCategory(value: string) {
    edit();
    category = value;
    settings = settingsFor(
      game?.categories.find((item) => item.id === value),
      settings,
    );
    const next =
      presetSettings(
        'party',
        game?.categories.find((item) => item.id === value),
        settings,
      ) ??
      presetSettings(
        'quick',
        game?.categories.find((item) => item.id === value),
        settings,
      );
    if (next) settings = next;
    // Core looks for the songs of the saved collection, so save it before the host presses start.
    if (settings.answerMode === 'year' && !disabled)
      void act('configure', { settings: { ...settings }, categoryId: category, revision: base });
  }
  function leave() {
    unsubscribe?.();
    client?.destroy();
    client = undefined;
    scope = null;
    view = { data: null, ready: false, busy: false, error: '', signIn: false };
    answer = '';
    dirty = false;
    editedFrom = undefined;
    audioEnabled = false;
    previousStage = '';
    copied = false;
    inviteUrl = '';
  }
  function join() {
    if (hosting) return;
    leave();
    lobbyError = '';
    scope = {
      scope: guild ? 'guild' : 'room',
      scopeId: guild || code.trim().toUpperCase(),
      nickname,
    };
    if (!/^(?:[A-Z0-9]{8}|\d{14,22})$/.test(scope.scopeId)) {
      leave();
      lobbyError = 'Enter the eight-character room code from your invite.';
      return;
    }
    const url = new URL('/games', location.origin);
    url.searchParams.set(guild ? 'guild' : 'room', scope.scopeId);
    inviteUrl = url.href;
    void replaceState(url, {});
    if (nickname.trim()) browserStorage.set('afterparty-display-name', nickname.trim());
    client = createGameClient(scope);
    unsubscribe = client.subscribe((state) => {
      view = state;
      if (state.data && !dirty) {
        settings = { ...state.data.game.settings };
        category = state.data.game.categoryId;
        base = state.data.game.revision;
      } else if (state.data && editedFrom && sameGameConfiguration(editedFrom, state.data.game)) {
        // Keep unsaved choices when guests arrive; actual remote setting changes stay a conflict.
        base = state.data.game.revision;
      }
    });
    client.start();
  }
  async function hostGame() {
    if (hosting || !mounted) return;
    hosting = true;
    lobbyError = '';
    let creator: ReturnType<typeof RoomClientFactory> | undefined;
    let stop = () => {};
    let message = '';
    try {
      const { createRoomClient } = await import('#lib/rooms/room-client.ts');
      if (!mounted) return;
      creator = createRoomClient();
      creatingRoom = creator;
      stop = creator.subscribe((value) => {
        message = value.error;
      });
      if (
        !(await creator.create(nickname.trim() ? `${nickname.trim()}'s game night` : 'Game night'))
      )
        throw Error(message || 'Your game room could not be created. Try again.');
      if (creatingRoom !== creator || !mounted) return;
      let created = '';
      const read = creator.subscribe((value) => {
        created = value.room?.code ?? '';
      });
      read();
      code = created;
      guild = '';
      hosting = false;
      join();
    } catch (error) {
      if (mounted)
        lobbyError =
          creator && error instanceof Error
            ? error.message
            : 'Game hosting could not load. Check your connection and try again.';
    } finally {
      stop();
      creator?.destroy();
      if (creatingRoom === creator) creatingRoom = undefined;
      hosting = false;
    }
  }
  async function act(action: string, fields: Record<string, unknown> = {}) {
    const actionClient = client;
    const result = await actionClient?.act(action, fields);
    if (client !== actionClient) return null;
    if (result && action === 'guess') {
      if (result.self.result?.correct) answer = '';
      else {
        await afterRender();
        if (
          client === actionClient &&
          game?.sessionId === result.game.sessionId &&
          round?.roundId === result.game.round?.roundId &&
          game?.phase === 'round' &&
          view.ready
        ) {
          answerInput?.focus({ preventScroll: true });
          answerInput?.select();
        }
      }
    }
    if (result && action === 'configure') useLatest();
    return result;
  }
  async function startGame() {
    if (disabled || stale || !availability.canStart || !validGameSettings(settings) || !client)
      return;
    if (
      dirty &&
      !(await act('configure', { settings: { ...settings }, categoryId: category, revision: base }))
    )
      return;
    await act('start');
  }
  async function share() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      copied = true;
    } catch {
      copied = false;
    }
  }
  onMount(() => {
    mounted = true;
    // Somebody may have typed a name before the page was ready.
    nickname ||= (browserStorage.get('afterparty-display-name') ?? '').slice(0, 24);
    const query = new URLSearchParams(location.search),
      room = query.get('room') ?? '',
      server = query.get('guild') ?? '';
    if (/^[A-Za-z0-9]{8}$/.test(room)) code = room.toUpperCase();
    if (/^\d{14,22}$/.test(server)) guild = server;
    invited = Boolean(code || guild);
    const timer = setInterval(() => tick++, 250);
    const reconnect = () => client?.reconnect();
    document.addEventListener('visibilitychange', reconnect);
    window.addEventListener('offline', reconnect);
    window.addEventListener('online', reconnect);
    return () => {
      mounted = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', reconnect);
      window.removeEventListener('offline', reconnect);
      window.removeEventListener('online', reconnect);
      creatingRoom?.destroy();
      leave();
    };
  });
</script>

<svelte:head>
  <title
    >{game?.phase === 'round' ? `Round ${game.roundNumber} · ` : ''}{yearGame
      ? 'Guess the year'
      : 'Guess the song'} · Afterparty</title
  ><meta
    name="description"
    content="A music quiz for your people. The songs play on the page. Invite friends and guess the year."
  />
</svelte:head>
<a class="skip" href="#game">Skip to game</a>
<div class="game-shell app-page">
  <AppHeader active="games" roomCode={scope?.scope === 'room' ? scope.scopeId : undefined} />
  <main class="app-main" id="game">
    {#snippet gamePageActions()}
      {#if scope}<button class="button secondary" onclick={leave}>Leave game</button><button
          class="button primary"
          onclick={() => void share()}
        >
          {copied ? 'Invite copied' : 'Invite friends'}<Icon name="link" size={16} />
        </button>{/if}
    {/snippet}
    <PageToolbar
      title="Games"
      description="A music quiz with your friends, on this page or with the bot in Discord."
      actions={gamePageActions}
    />
    {#if !scope}
      <section class={['welcome', { 'in-game': voiceGame }]}>
        {#if !voiceGame}<h2>Know the song.<br />Own the night<span class="red">.</span></h2>
          <p class="intro">
            That first note. The scramble for the title. The friend who somehow knows every song.
            Bring them all.
          </p>{/if}
        {#if !voiceGame}
          <div class="own-songs">
            <h2>
              {invited ? 'You are invited.' : 'Guess the year, on this page.'}
            </h2>
            <p>
              The songs play right here, in a YouTube player. It shows the title, so the question is
              when the song came out. The closest year gets the most points.
            </p>
          </div>
          <div class="entry-grid">
            <section class="entry-card">
              <span class="step">01 / YOUR PEOPLE</span>
              <h2>Make it a game night.</h2>
              <p>Start a private room, send the invite and pick your soundtrack together.</p>
              <label for="nickname">Nickname</label><input
                id="nickname"
                bind:value={nickname}
                maxlength="24"
                placeholder="What should we call you?"
                autocomplete="nickname"
              /><button
                class="primary"
                disabled={!mounted || hosting}
                onclick={() => void hostGame()}
              >
                {hosting ? 'Creating your room…' : 'Host a game'}<Icon name="arrow" size={18} />
              </button>
            </section>
            <form
              class="entry-card"
              onsubmit={(event) => {
                event.preventDefault();
                join();
              }}
            >
              <span class="step">02 / ALREADY INVITED?</span>
              <h2>Your friends are waiting.</h2>
              <p>Use their room code. Everyone gets their own score and a place on the board.</p>
              {#if guild}<p class="scope-note">Playing with your Discord server.</p>{:else}<label
                  for="room-code"
                >
                  Room code
                </label><input
                  id="room-code"
                  bind:value={code}
                  required
                  minlength="8"
                  maxlength="8"
                  pattern={'[A-Za-z0-9]{8}'}
                  placeholder="8-character code"
                  autocapitalize="characters"
                  autocomplete="off"
                />{/if}<button disabled={!mounted || hosting}>
                Join lobby<Icon name="users" size={18} />
              </button>
            </form>
          </div>
          {#if lobbyError}<p role="alert" class="notice">{lobbyError}</p>{/if}
        {/if}
        {#if !invited}<VoiceGame enabled={mounted} bind:active={voiceGame} />{/if}
      </section>
    {:else}
      <div class="room-bar context-bar">
        <div>
          <span class="eyebrow red">{yearGame ? 'GUESS THE YEAR' : 'GUESS THE SONG'}</span>
          <p>
            {scope.scope === 'room' ? 'Room' : 'Server'} <strong>{scope.scopeId}</strong><span
              class={['connection', { online: view.ready }]}
            >
              {view.ready ? 'Connected' : 'Connecting'}
            </span>
          </p>
        </div>
      </div>
      {#if inviteUrl}<details class="invite">
          <summary>Game invite link</summary><input
            aria-label="Game invite link"
            readonly
            value={inviteUrl}
            onclick={(event) => event.currentTarget.select()}
          />
        </details>{/if}
      {#if view.error}<div class="notice" role="status">
          {view.error}<button class="subtle" onclick={() => client?.rejoin()}>
            Reconnect game
          </button>{#if view.signIn}<a href="/api/auth/discord" data-sveltekit-reload>
              Sign in with Discord
            </a>{/if}
        </div>{/if}
      {#if !game}<div class="joining" role="status">
          <div class="record"></div>
          <h2>{view.error ? 'This game isn’t ready yet.' : 'Finding your people…'}</h2>
          <p>
            {view.error
              ? 'Check the invite, then reconnect or return to your host.'
              : 'Your game lobby is on its way.'}
          </p>
        </div>{:else}
        {#snippet nextRound()}
          {#if view.data?.canManage}<button
              class="primary next"
              {disabled}
              onclick={() => void act('next')}
            >
              {lastRound ? 'Show final scores' : 'Next round'}<Icon name="arrow" />
            </button>{:else}<p class="waiting">
              {lastRound ? 'Final scores coming up…' : 'The host will start the next round.'}
            </p>{/if}
        {/snippet}
        {#snippet roundFooter(round: NonNullable<GuessPublicState['round']>)}
          <div class="round-footer">
            {#if typeof round.skipVotes === 'number' && typeof round.skipRequired === 'number'}<button
                class="text-button"
                disabled={disabled || view.data?.self.skipVoted || remaining <= 0 || countdown > 0}
                onclick={() => void act('skip')}
              >
                {view.data?.self.skipVoted ? 'Skip vote counted' : 'Stuck? Vote to skip'} ({round.skipVotes}/{round.skipRequired})
              </button>{/if}{#if view.data?.canManage}<button
                class="subtle"
                {disabled}
                onclick={() => void act('reveal')}
              >
                Reveal answer
              </button>{/if}
          </div>
        {/snippet}
        <div class="game-grid">
          <section
            class={['stage', { 'with-video': showVideo }]}
            aria-label={yearGame ? 'Guess the year round' : 'Guess the song round'}
          >
            <div class="stage-top">
              <span class="eyebrow">
                {game.phase === 'lobby'
                  ? 'BEFORE THE FIRST NOTE'
                  : game.phase === 'round'
                    ? 'LISTEN & GUESS'
                    : game.phase === 'reveal'
                      ? 'THE REVEAL'
                      : 'THE FINAL SCORES'}
              </span><span>
                {game.phase === 'lobby'
                  ? `${players.length} ${players.length === 1 ? 'player' : 'players'}`
                  : `Round ${game.roundNumber}/${game.settings.roundCount}`}
              </span>
            </div>
            {#if showVideo && round?.video && round.song}<YearVideo
                round={round.roundId}
                video={round.video}
                title={`${round.song.title} · ${round.song.artist}`}
                {elapsed}
              />{/if}
            {#if game.phase === 'lobby'}
              <h2 bind:this={stageHeading} tabindex="-1">
                {view.data?.canManage ? 'Set the mood.' : 'Get comfortable.'}
              </h2>
              <p class="stage-intro">
                {view.data?.canManage
                  ? 'Pick a soundtrack and a pace. We’ll handle the scorekeeping.'
                  : 'The host is picking your soundtrack. Your spot on the board is ready.'}
              </p>
              {#if game.categories.some((item) => item.id === 'synthetic-test')}<p
                  class="notice compact"
                >
                  Audio check mode uses generated tones and fictional songs. Choose a music category
                  for a music quiz.
                </p>{/if}
              {#if view.data?.canManage}
                <label for="category">Your soundtrack</label><select
                  id="category"
                  value={category}
                  {disabled}
                  onchange={(event) => changeCategory(event.currentTarget.value)}
                >
                  {#each game.categories as item}<option value={item.id}>
                      {item.name}{item.available ? '' : ' · Not loaded'}
                    </option>{/each}
                </select>
                <div class="presets" role="group" aria-label="Game pace">
                  {#each presetsFor(chosenCategory) as option}<button
                      class={[
                        'preset',
                        {
                          selected:
                            settings.durationSeconds === option.seconds &&
                            settings.roundCount ===
                              presetSettings(option.id, chosenCategory, settings)?.roundCount,
                        },
                      ]}
                      aria-pressed={settings.durationSeconds === option.seconds &&
                        settings.roundCount ===
                          presetSettings(option.id, chosenCategory, settings)?.roundCount}
                      disabled={disabled || !presetSettings(option.id, chosenCategory, settings)}
                      onclick={() => preset(option.id)}
                    >
                      <span>{option.name}</span><strong>
                        {option.seconds}s
                        <small>
                          × {presetSettings(option.id, chosenCategory, settings)?.roundCount ??
                            option.rounds} rounds
                        </small>
                      </strong>
                      <p>{option.description}</p>
                    </button>{/each}
                </div>
                <details class="advanced" bind:open={advanced}>
                  <summary>
                    Fine-tune the game <span>
                      {choosingYear ? 'Timing & rounds' : 'Timing, hints & scoring'}
                    </span>
                  </summary>
                  <form
                    onsubmit={(event) => {
                      event.preventDefault();
                      if (!stale)
                        void act('configure', { settings, categoryId: category, revision: base });
                    }}
                  >
                    <fieldset {disabled}>
                      <legend class="sr-only">Game settings</legend>{#if !choosingYear}<label>
                          Answer mode<select
                            bind:value={settings.answerMode}
                            onchange={edit}
                            disabled={game.settings.answerMode === undefined}
                          >
                            <option value="title">Song title</option><option value="artist">
                              Artist name
                            </option>
                          </select>
                        </label>{/if}
                      <div class="settings-grid">
                        <label>
                          Round seconds<input
                            type="number"
                            min="15"
                            max={availability.maxDurationSeconds}
                            step="1"
                            required
                            bind:value={settings.durationSeconds}
                            oninput={edit}
                          />
                        </label><label>
                          Rounds<input
                            type="number"
                            min="1"
                            max={Math.max(1, availability.maxRounds)}
                            step="1"
                            required
                            bind:value={settings.roundCount}
                            oninput={edit}
                          />
                        </label>{#if !choosingYear}<label>
                            Starting points<input
                              type="number"
                              min="100"
                              max="2000"
                              step="1"
                              required
                              bind:value={settings.maxPoints}
                              oninput={edit}
                            />
                          </label><label>
                            Minimum points<input
                              type="number"
                              min="0"
                              max={settings.maxPoints}
                              step="1"
                              required
                              bind:value={settings.minPoints}
                              oninput={edit}
                            />
                          </label>{/if}
                      </div>
                      {#if !choosingYear}<label class="toggle">
                          <input
                            type="checkbox"
                            bind:checked={settings.hints}
                            onchange={edit}
                          />Late hints
                        </label>{/if}<button
                        class="subtle"
                        disabled={disabled || stale || !dirty || !validGameSettings(settings)}
                      >
                        Save settings
                      </button>
                    </fieldset>
                  </form>
                </details>
                {#if stale}<p class="notice" role="status">
                    The lobby changed while you edited.<button onclick={useLatest}>
                      Use latest settings
                    </button>
                  </p>{/if}
              {:else}<div class="guest-summary">
                  <span>YOUR SOUNDTRACK</span>
                  <h2>{chosenCategory?.name ?? 'The host’s choice'}</h2>
                  <p>
                    {settings.roundCount} rounds · {settings.durationSeconds} seconds · {choosingYear
                      ? 'Guess the year'
                      : settings.answerMode === 'artist'
                        ? 'Name the artist'
                        : 'Name the song'}
                  </p>
                </div>{/if}
              {#if !availability.canStart}<div class="source-status" role="status">
                  <h3>
                    {view.data?.sourceState === 'loading'
                      ? 'Finding your soundtrack…'
                      : 'We need some songs first.'}
                  </h3>
                  <p>
                    {view.data?.sourceState === 'loading'
                      ? 'The host can start once the song library is ready.'
                      : view.data?.canManage
                        ? 'Load songs or choose a category with recordings that fit your game.'
                        : 'Your host needs to load songs or choose another category.'}
                  </p>
                  {#if view.data?.sourceState !== 'loading'}<p>
                      The songs are ready when you play with Discord. <a
                        class="with-discord"
                        href="/games"
                        data-sveltekit-reload
                      >
                        Play with real songs
                      </a>.
                    </p>{/if}
                  {#if view.data?.canManage && view.data.canPrepare && view.data.sourceState !== 'ready'}<button
                      disabled={disabled || view.data.sourceState === 'loading'}
                      onclick={() => void act('prepare')}
                    >
                      {view.data.sourceState === 'loading'
                        ? 'Loading quiz songs…'
                        : 'Load quiz songs'}
                    </button>{/if}
                </div>{/if}
              <div class="start-bar">
                <div>
                  <strong>{settings.roundCount} rounds · {settings.durationSeconds}s each</strong>
                  <p>
                    {finding && view.data?.canManage
                      ? 'Looking for the songs on YouTube. It can take a minute the first time.'
                      : choosingYear
                        ? 'Guess the year · 100 points less for each year you miss by'
                        : `${settings.answerMode === 'artist' ? 'Guess the artist' : 'Guess the song'} · ${settings.hints ? 'Late hints on' : 'No hints'}`}
                  </p>
                </div>
                {#if view.data?.canManage}<button
                    class="primary"
                    disabled={disabled ||
                      stale ||
                      finding ||
                      !availability.canStart ||
                      !validGameSettings(settings)}
                    onclick={() => void startGame()}
                  >
                    {view.busy
                      ? 'Getting ready…'
                      : finding
                        ? `Finding songs ${songsReady}/${settings.roundCount}`
                        : 'Start game'}<Icon name="play" size={18} />
                  </button>{:else}<span class="waiting">Waiting for the host</span>{/if}
              </div>
            {:else if game.phase === 'round' && round && yearGame}
              <div class="round-title">
                <h2 bind:this={stageHeading} tabindex="-1">When did this come out?</h2>
                <div class={['countdown', { urgent: remaining <= 10 && countdown === 0 }]}>
                  <strong>{Math.ceil(remaining).toString().padStart(2, '0')}</strong><span>
                    seconds
                  </span>
                </div>
              </div>
              <progress
                aria-label="Round time remaining"
                max={game.settings.durationSeconds}
                value={remaining}
              ></progress>
              <div class="round-stats">
                <span>Closest year gets the most points</span><span>
                  {game.answeredCount}/{players.length} locked in
                </span>
              </div>
              {#key round.roundId}<YearAnswer
                  locked={view.data?.self.year}
                  disabled={disabled || remaining <= 0 || countdown > 0}
                  busy={view.busy}
                  onlock={(year) => void act('guess', { text: String(year) })}
                />{/key}
              {@render roundFooter(round)}
            {:else if game.phase === 'round' && round}
              <div class={['round-visual', { counting: countdown > 0, solved: answered }]}>
                <div class="record">
                  <span>{countdown > 0 ? countdown : answered ? '✓' : 'ap.'}</span>
                </div>
                <span class="eyebrow">
                  {countdown > 0 ? 'HERE IT COMES' : answered ? 'YOU FOUND IT' : 'TRUST YOUR EARS'}
                </span>
              </div>
              <div class="round-title">
                <h2 bind:this={stageHeading} tabindex="-1">
                  {countdown > 0
                    ? 'Get ready.'
                    : answered
                      ? 'That’s the one.'
                      : game.settings.answerMode === 'artist'
                        ? 'Who’s the artist?'
                        : 'What’s the song?'}
                </h2>
                <div class={['countdown', { urgent: remaining <= 10 && countdown === 0 }]}>
                  <strong>{Math.ceil(remaining).toString().padStart(2, '0')}</strong><span>
                    seconds
                  </span>
                </div>
              </div>
              <progress
                aria-label="Round time remaining"
                max={game.settings.durationSeconds}
                value={remaining}
              ></progress>
              <div class="round-stats">
                <span>
                  {answered
                    ? `${view.data?.self.result?.awarded ?? 0} points earned`
                    : `${points} points up for grabs`}
                </span><span>{game.answeredCount}/{players.length} found it</span>
              </div>
              {#key `${game.sessionId}:${round.roundId}`}<GameAudio
                  available={view.data?.mediaAvailable === true}
                  active={view.ready && remaining > 0 && now >= round.startsAt}
                  {elapsed}
                  autoPlay={audioEnabled}
                  onEnabled={() => {
                    audioEnabled = true;
                  }}
                  onDisabled={() => {
                    audioEnabled = false;
                  }}
                  fetchAudio={(signal) => client!.media(signal)}
                />{/key}
              {#if answered}<div class="correct" role="status">
                  <span>✓</span>
                  <div>
                    <strong>Correct! +{view.data?.self.result?.awarded ?? 0} points</strong>
                    <p>Sit tight. Let’s see who else gets it.</p>
                  </div>
                </div>{:else}<form
                  class="answer"
                  onsubmit={(event) => {
                    event.preventDefault();
                    if (!disabled && remaining > 0 && now >= round.startsAt && answer.trim())
                      void act('guess', { text: answer });
                  }}
                >
                  <label for="answer">
                    {game.settings.answerMode === 'artist' ? 'Artist name' : 'Song title'}
                  </label>
                  <div>
                    <input
                      id="answer"
                      bind:this={answerInput}
                      bind:value={answer}
                      maxlength="120"
                      autocomplete="off"
                      placeholder={game.settings.answerMode === 'artist'
                        ? 'You know this voice…'
                        : 'It’s on the tip of your tongue…'}
                      disabled={disabled || remaining <= 0 || countdown > 0}
                    /><button
                      class="primary"
                      disabled={disabled || remaining <= 0 || countdown > 0 || !answer.trim()}
                    >
                      {view.busy ? 'Sending…' : 'Submit answer'}
                    </button>
                  </div>
                  {#if view.data?.self.result && !view.data.self.result.correct}<p
                      class="feedback"
                      role="status"
                    >
                      Not quite. Take another shot.
                    </p>{/if}
                </form>{/if}
              <div class="hints" aria-live="polite">
                {#if round.hints.artistInitial}<span>
                    Artist starts with <strong>{round.hints.artistInitial}</strong>
                  </span>{/if}{#if round.hints.titleWordCount}<span>
                    <strong>{round.hints.titleWordCount}</strong> words in the title
                  </span>{/if}{#if round.hints.artistWordCount}<span>
                    <strong>{round.hints.artistWordCount}</strong> words in the artist name
                  </span>{/if}
              </div>
              {#if remaining <= 0}<p role="status" class="notice">
                  Time’s up. Waiting for the reveal…
                </p>{/if}
              {@render roundFooter(round)}
            {:else if game.phase === 'reveal' && yearGame}
              <p class="eyebrow red">IT CAME OUT IN</p>
              <h2 class="revealed-title" bind:this={stageHeading} tabindex="-1">
                {round?.answer?.year ?? 'Waiting for the reveal…'}
              </h2>
              <p class="artist">{round?.answer?.title} · {round?.answer?.artist}</p>
              <div class="reveal-summary">
                <strong>+{view.data?.self.result?.awarded ?? 0}</strong><span>
                  {yearFeedback}
                </span>
              </div>
              {@render nextRound()}
            {:else if game.phase === 'reveal'}
              <div class="reveal-icon" aria-hidden="true"><Icon name="music" size={38} /></div>
              <p class="eyebrow red">
                {game.settings.answerMode === 'artist' ? 'THE ARTIST WAS' : 'THE SONG WAS'}
              </p>
              <h2 class="revealed-title" bind:this={stageHeading} tabindex="-1">
                {game.settings.answerMode === 'artist'
                  ? (round?.answer?.artist ?? 'Waiting for the reveal…')
                  : (round?.answer?.title ?? 'Waiting for the reveal…')}
              </h2>
              <p class="artist">
                {game.settings.answerMode === 'artist'
                  ? round?.answer?.title
                  : round?.answer?.artist}
              </p>
              <div class="reveal-summary">
                <strong>{game.answeredCount}</strong><span>
                  {game.answeredCount === 1
                    ? 'person got it right.'
                    : 'people got it right.'}<small>
                    {answered ? 'Including you. Nicely done.' : 'The next one could be yours.'}
                  </small>
                </span>
              </div>
              {@render nextRound()}
            {:else if game.phase === 'results'}
              <p class="eyebrow red">THE BRAGGING RIGHTS GO TO</p>
              <h2 bind:this={stageHeading} tabindex="-1">
                {winners.length === 1
                  ? `${winners[0].nickname}.`
                  : winners.length > 1
                    ? 'The joint champions.'
                    : 'The next game.'}
              </h2>
              <p class="stage-intro">
                {winners.length > 1
                  ? winners.map((player) => player.nickname).join(' · ')
                  : winners.length === 1
                    ? `${winners[0].total.toLocaleString()} points. A soundtrack well played.`
                    : 'No points this time. New soundtrack, fresh start?'}
              </p>
              <div class="podium">
                {#each players.slice(0, 3) as player (player.id)}<div
                    class={{ champion: player.rank === 1 && player.total > 0 }}
                  >
                    <span>#{player.rank}</span>
                    <h2>{player.nickname}</h2>
                    <strong>{player.total.toLocaleString()}</strong>
                    <p>{player.id === view.data?.self.participantId ? 'That’s you' : 'points'}</p>
                  </div>{/each}
              </div>
              {#if view.data?.canManage}<button
                  class="primary next"
                  {disabled}
                  onclick={() => void act('reset')}
                >
                  Back to lobby<Icon name="arrow" />
                </button>{:else}<p class="waiting">The host can set up another game.</p>{/if}
            {/if}
            {#if view.data?.canManage && ['round', 'reveal'].includes(game.phase)}<details
                class="host-tools"
              >
                <summary>Host controls</summary><button
                  class="subtle"
                  {disabled}
                  onclick={() => {
                    if (confirm('End this game and show the final scores?')) void act('end');
                  }}
                >
                  End game
                </button>
              </details>{/if}
          </section>
          <aside class="leaderboard" aria-label="Leaderboard">
            <div class="board-heading">
              <h2>{game.phase === 'results' ? 'Final standings' : 'The leaderboard'}</h2>
              <span>{players.length}</span>
            </div>
            <p class="board-intro">
              {yearGame ? 'The closest year wins the round.' : 'Fast ears. Faster answers.'}
            </p>
            <ol class="scores">
              {#each players as player (player.id)}<li
                  class={{ self: player.id === view.data?.self.participantId }}
                >
                  <span class="rank">{String(player.rank).padStart(2, '0')}</span>
                  <div>
                    <strong>{player.nickname}</strong><small>
                      {game.phase === 'reveal' && player.year !== undefined
                        ? `Said ${player.year} · +${player.awarded ?? 0}`
                        : player.id === view.data?.self.participantId
                          ? 'You'
                          : player.hasAnswered && game.phase === 'round'
                            ? yearGame
                              ? 'Locked in'
                              : 'Found it'
                            : 'In the game'}
                    </small>
                  </div>
                  <b>
                    {player.total.toLocaleString()}
                  </b>{#if player.hasAnswered && game.phase === 'round'}<span
                      class="answered"
                      aria-label={yearGame ? 'Locked in' : 'Answered correctly'}
                    >
                      ✓
                    </span>{/if}
                </li>{/each}
            </ol>
            <p class="board-note">
              {game.phase === 'lobby'
                ? 'Share the invite. There’s room for your rivals.'
                : self
                  ? `You’re #${self.rank}. Every song is another chance.`
                  : 'The next song could change everything.'}
            </p>
          </aside>
        </div>
      {/if}
    {/if}
  </main>
  <AppFooter />
</div>

<style>
  * {
    box-sizing: border-box;
  }
  a {
    color: inherit;
    text-decoration: none;
  }
  h2,
  h2,
  h3,
  p {
    margin: 0;
  }
  button,
  input,
  select {
    font: inherit;
  }
  button,
  a,
  input,
  select {
    -webkit-tap-highlight-color: transparent;
  }
  .red {
    color: #ff3d52;
  }
  .game-shell {
    min-height: 100dvh;
    background: #0c0d10;
  }

  .entry-card:first-child {
    border-top: 2px solid var(--red);
  }
  .eyebrow,
  .step {
    font-size: clamp(12px, 0.48vw, 18px);
    letter-spacing: 1.8px;
    font-weight: 650;
    line-height: 1.7;
  }
  .welcome {
    padding-top: clamp(16px, 2vw, 36px);
    max-width: 1300px;
  }
  .welcome > h2 {
    font-size: clamp(52px, 6.4vw, 100px);
    line-height: 1.02;
    letter-spacing: -0.065em;
    margin: 24px 0;
    font-weight: 750;
  }
  .intro {
    max-width: 640px;
    color: var(--muted);
    font-size: 18px;
    line-height: 1.75;
  }
  .welcome.in-game {
    display: block;
    max-width: none;
    padding-top: 0;
  }
  .with-discord {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .own-songs {
    grid-column: 1 / -1;
    margin-top: 40px;
  }
  .own-songs h2 {
    font-size: var(--panel-title);
    letter-spacing: -0.04em;
  }
  .own-songs p {
    max-width: 640px;
    margin-top: 8px;
    color: var(--muted);
    line-height: 1.7;
  }
  .entry-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    max-width: 1160px;
    margin-top: 24px;
    gap: 24px;
  }
  @media (max-width: 760px) {
  }
  .entry-card {
    padding: var(--panel-space);
    display: flex;
    flex-direction: column;
    align-items: stretch;
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    background: var(--surface);
    min-width: 0;
  }
  .entry-card + .entry-card {
    padding: var(--panel-space);
    border: 1px solid var(--line);
  }
  .step {
    color: #96919e;
  }
  .entry-card h2 {
    margin: 16px 0 12px;
    font-size: var(--panel-title);
    line-height: 1.2;
    letter-spacing: -0.04em;
  }
  .entry-card p {
    color: var(--muted);
    font-size: clamp(15px, 0.6vw, 24px);
    line-height: 1.75;
    margin-bottom: 26px;
    max-width: 400px;
  }
  .entry-card button {
    margin-top: 18px;
    justify-content: space-between;
  }
  .entry-card input {
    width: 100%;
  }
  label {
    display: block;
    font-size: var(--control-font);
    color: #d7d3dd;
    margin: 0 0 10px;
  }
  input,
  select {
    min-height: 48px;
    background: #101216;
    border: 1px solid #424753;
    border-radius: var(--control-radius);
    color: inherit;
    padding: 11px 14px;
    width: 100%;
  }
  select {
    cursor: pointer;
  }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: var(--control-height);
    padding: 12px 18px;
    border: 1px solid #3b3841;
    border-radius: var(--control-radius);
    background: var(--surface-raised);
    color: #f2eff5;
    font-weight: 600;
    font-size: var(--control-font);
    cursor: pointer;
  }
  button:hover {
    background: #2a282e;
  }
  button:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }
  button.primary {
    background: #ff263e;
    color: #100b0e;
    border-color: #ff263e;
  }
  button.primary:hover {
    background: #ff6274;
  }
  button.subtle {
    background: #18171b;
  }
  button:focus-visible,
  a:focus-visible,
  input:focus-visible,
  select:focus-visible,
  summary:focus-visible {
    outline: 2px solid #ff6274;
    outline-offset: 4px;
  }
  h2:focus {
    outline: none;
  }
  .room-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
    flex-wrap: wrap;
  }
  .room-bar p {
    margin-top: 8px;
    font-size: var(--control-font);
    color: var(--muted);
  }
  .room-bar strong {
    letter-spacing: 1px;
    color: #f2eff5;
    margin-left: 5px;
  }
  .connection {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-left: 18px;
    font-size: clamp(12px, 0.48vw, 18px);
  }
  .connection:before {
    content: '';
    width: 5px;
    height: 8px;
    background: var(--muted);
    border-radius: 50%;
  }
  .connection.online:before {
    background: #ff263e;
  }
  .invite {
    margin-top: 15px;
    max-width: 600px;
  }
  summary {
    cursor: pointer;
    min-height: 44px;
    align-content: center;
    font-size: var(--control-font);
    color: var(--muted);
  }
  .invite input {
    margin-top: 10px;
    font-size: var(--control-font);
  }
  .game-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) clamp(280px, 18vw, 520px);
    gap: 28px;
    margin-top: 28px;
    align-items: start;
  }
  .stage {
    background: var(--surface);
    border: 1px solid #333742;
    padding: clamp(26px, 2.7vw, 44px);
    border-radius: var(--panel-radius);
    min-width: 0;
  }
  .stage-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    color: var(--muted);
    font-size: clamp(13px, 0.5vw, 20px);
    margin-bottom: 30px;
  }
  .stage-top .eyebrow {
    font-size: clamp(11px, 0.45vw, 18px);
  }
  .stage h2 {
    font-size: clamp(34px, 2.3vw, 78px);
    line-height: 1.12;
    letter-spacing: -0.045em;
    overflow-wrap: anywhere;
  }
  .stage.with-video .revealed-title {
    margin: 8px 0;
  }
  .stage-intro {
    color: var(--muted);
    font-size: clamp(15px, 0.6vw, 24px);
    line-height: 1.75;
    margin: 16px 0 28px;
    max-width: 64ch;
  }
  .stage > select {
    margin-bottom: 22px;
  }
  .presets {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin: 0 0 24px;
  }
  button.preset {
    display: block;
    text-align: left;
    min-width: 0;
    padding: 22px 18px;
    background: #101216;
    border-color: #3c414c;
    border-radius: 14px;
  }
  .preset.selected {
    border-color: #ff6376;
    background: #2b1b24;
    box-shadow: inset 0 0 0 1px #ff6376;
  }
  .preset > span {
    font-size: var(--control-font);
    font-weight: 650;
  }
  .preset strong {
    display: block;
    font-size: clamp(29px, 1.5vw, 50px);
    letter-spacing: -1px;
    margin: 16px 0 10px;
  }
  .preset small {
    font-size: clamp(12px, 0.48vw, 18px);
    font-weight: 500;
    letter-spacing: 0;
    color: #c0bac9;
  }
  .preset p {
    color: #b6b7c4;
    font-size: clamp(12px, 0.48vw, 18px);
    line-height: 1.7;
    font-weight: 400;
  }
  .advanced {
    border: 1px solid #373c47;
    border-radius: 14px;
    background: #101216;
    padding: 0 18px;
    margin-bottom: 24px;
  }
  .advanced summary {
    padding: 16px 0;
    color: #ddd7e4;
    font-size: var(--control-font);
  }
  .advanced summary span {
    margin-left: 18px;
    color: #8d8797;
    font-size: clamp(12px, 0.48vw, 18px);
  }
  .advanced form {
    padding: 15px 0 24px;
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  .settings-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 18px 14px;
    margin: 18px 0;
  }
  .settings-grid input {
    margin-top: 9px;
  }
  .toggle {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .start-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
    margin-top: 28px;
    flex-wrap: wrap;
  }
  .start-bar strong {
    font-size: clamp(15px, 0.6vw, 24px);
  }
  .start-bar p {
    color: var(--muted);
    font-size: clamp(13px, 0.5vw, 20px);
    margin-top: 8px;
  }
  .waiting {
    font-size: var(--control-font);
    color: #b8b0c1;
    line-height: 1.8;
  }
  .notice,
  .source-status {
    padding: 18px;
    background: #21171d;
    border: 1px solid #583444;
    border-radius: 12px;
    font-size: var(--control-font);
    line-height: 1.8;
    margin: 20px 0;
  }
  .notice button,
  .notice a {
    margin: 8px 0 0 14px;
  }
  .notice.compact {
    padding: 12px 15px;
    font-size: clamp(13px, 0.5vw, 20px);
  }
  .source-status h3 {
    font-size: clamp(15px, 0.6vw, 24px);
  }
  .source-status p {
    color: #c8becc;
    margin: 8px 0 15px;
  }
  .guest-summary {
    padding: 25px;
    border: 1px solid #353039;
    background: #18151a;
    border-radius: var(--panel-radius);
  }
  .guest-summary > span {
    font-size: clamp(11px, 0.45vw, 18px);
    color: #a99cb2;
    letter-spacing: 1.5px;
  }
  .guest-summary h2 {
    margin: 12px 0;
    font-size: 26px;
    letter-spacing: -1px;
  }
  .guest-summary p {
    font-size: var(--control-font);
    color: #bcb2c5;
    line-height: 1.7;
  }
  .round-visual {
    display: flex;
    align-items: center;
    gap: 22px;
    margin: 14px 0 28px;
  }
  .record {
    width: 96px;
    height: 96px;
    flex-shrink: 0;
    border-radius: 50%;
    background: repeating-radial-gradient(circle, #17161a 0 4px, #28252c 5px 6px);
    display: grid;
    place-items: center;
    border: 1px solid #37313b;
  }
  .record span {
    width: 46px;
    height: 46px;
    border-radius: 50%;
    background: #ff263e;
    display: grid;
    place-items: center;
    font-size: 23px;
    font-weight: 750;
    color: #100b0d;
    letter-spacing: -2px;
  }
  .round-visual.solved .record span {
    background: #e9e6df;
    font-size: 27px;
    letter-spacing: 0;
  }
  .round-visual > .eyebrow {
    color: #b1a3ba;
  }
  .round-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
    margin-bottom: 26px;
  }
  .countdown {
    text-align: right;
    flex-shrink: 0;
  }
  .countdown strong {
    display: block;
    font-size: clamp(56px, 3.8vw, 104px);
    font-weight: 650;
    line-height: 1;
    letter-spacing: -0.06em;
    font-variant-numeric: tabular-nums;
  }
  .countdown span {
    font-size: clamp(12px, 0.48vw, 18px);
    color: var(--muted);
  }
  .countdown.urgent strong {
    color: #ff6274;
  }
  progress {
    appearance: none;
    width: 100%;
    height: 8px;
    accent-color: #ff263e;
    display: block;
    border: 0;
  }
  .round-stats {
    display: flex;
    justify-content: space-between;
    font-size: clamp(12px, 0.48vw, 18px);
    color: #bcb3c5;
    margin: 12px 0 25px;
    gap: 16px;
  }
  .answer {
    margin: 28px 0 10px;
  }
  .answer > div {
    display: flex;
    gap: 10px;
  }
  .answer input {
    flex: 1;
    min-width: 0;
  }
  .answer button {
    flex-shrink: 0;
  }
  .answer label {
    margin-bottom: 12px;
  }
  .feedback {
    color: #d8b6c4;
    margin: 12px 0;
    font-size: var(--control-font);
  }
  .correct {
    display: flex;
    gap: 18px;
    align-items: center;
    padding: 24px;
    background: #211d20;
    border: 1px solid #66515b;
    border-radius: var(--panel-radius);
    margin: 28px 0;
  }
  .correct > span {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: #f1e9ea;
    color: #3c252d;
    font-size: 25px;
    flex-shrink: 0;
  }
  .correct strong {
    font-size: 16px;
  }
  .correct p {
    color: #bbb0bc;
    font-size: var(--control-font);
    line-height: 1.7;
    margin-top: 8px;
  }
  .hints {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    margin: 20px 0;
  }
  .hints > span {
    border: 1px solid #403343;
    padding: 9px 12px;
    border-radius: 5px;
    font-size: clamp(13px, 0.5vw, 20px);
    color: #c2b3ca;
  }
  .round-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 15px;
    border-top: 1px solid #2b282f;
    padding-top: 18px;
    margin-top: 28px;
  }
  button.text-button {
    background: none;
    border: 0;
    padding: 10px 0;
    color: #bfb1cb;
    font-size: clamp(13px, 0.5vw, 20px);
    text-align: left;
  }
  .reveal-icon {
    display: grid;
    place-items: center;
    width: 90px;
    height: 90px;
    background: #26151c;
    border-radius: 50%;
    color: #ff5066;
    margin: 16px 0 36px;
  }
  .stage .revealed-title {
    font-size: clamp(38px, 5vw, 68px);
    margin: 18px 0;
  }
  .artist {
    font-size: 20px;
    color: #bcb1c6;
    line-height: 1.6;
  }
  .reveal-summary {
    display: flex;
    gap: 20px;
    align-items: center;
    margin: 34px 0;
  }
  .reveal-summary > strong {
    font-size: 55px;
    letter-spacing: -3px;
    color: #ff6274;
  }
  .reveal-summary > span {
    font-size: var(--control-font);
  }
  .reveal-summary small {
    display: block;
    color: #aaa0b3;
    font-size: var(--control-font);
    margin-top: 10px;
  }
  .next {
    min-width: 220px;
    justify-content: space-between;
  }
  .host-tools {
    border-top: 1px solid #302930;
    margin-top: 30px;
    padding-top: 8px;
  }
  .host-tools button {
    margin: 8px 0;
  }
  .podium {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
    margin: 35px 0;
  }
  .podium > div {
    background: #19161b;
    border: 1px solid #3b303e;
    padding: 22px 14px;
    border-radius: var(--panel-radius);
    min-width: 0;
  }
  .podium .champion {
    border-color: #ff3d52;
    background: #2a1720;
  }
  .podium span {
    color: #b39cbd;
    font-size: clamp(15px, 0.6vw, 24px);
  }
  .podium h2 {
    font-size: clamp(15px, 0.6vw, 24px);
    line-height: 1.5;
    overflow-wrap: anywhere;
    margin: 16px 0 10px;
  }
  .podium strong {
    font-size: 30px;
    font-weight: 600;
    letter-spacing: -1px;
  }
  .podium p {
    color: #a99caf;
    font-size: clamp(12px, 0.48vw, 18px);
    margin-top: 7px;
  }
  .leaderboard {
    border: 1px solid var(--line);
    border-top: 2px solid var(--red);
    border-radius: 20px;
    background: var(--surface);
    padding: 24px;
    position: sticky;
    top: 24px;
    min-width: 0;
  }
  .board-heading {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 15px;
  }
  .board-heading h2 {
    font-size: 20px;
    letter-spacing: -0.7px;
  }
  .board-heading > span {
    color: #ac9bb5;
    font-size: var(--control-font);
  }
  .board-intro {
    color: #9f92a8;
    font-size: clamp(13px, 0.5vw, 20px);
    line-height: 1.7;
    margin-top: 10px;
  }
  .scores {
    list-style: none;
    margin: 22px 0 0;
    padding: 0;
    max-height: min(60vh, 580px);
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: #555a68 transparent;
  }
  .scores li {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 18px 0;
    border-top: 1px solid var(--line);
    min-width: 0;
  }
  .rank {
    font-size: var(--control-font);
    color: #a8a4b4;
    min-width: 20px;
  }
  .scores li > div {
    min-width: 0;
    flex: 1;
  }
  .scores strong {
    font-size: var(--control-font);
    display: block;
    overflow-wrap: anywhere;
    font-weight: 550;
  }
  .scores small {
    display: block;
    font-size: clamp(11px, 0.45vw, 18px);
    color: #9f8ea9;
    margin-top: 7px;
  }
  .scores b {
    font-size: clamp(15px, 0.6vw, 24px);
    letter-spacing: -0.5px;
  }
  .scores .self {
    border: 1px solid #68404d;
    border-radius: 12px;
    padding: 16px 12px;
    background: #2a1b23;
    margin: 8px 0;
  }
  .scores .self .rank {
    color: #ff6274;
  }
  .scores .self strong {
    color: #fff;
  }
  .answered {
    font-size: clamp(15px, 0.6vw, 24px);
    color: #d5becd;
  }
  .board-note {
    color: var(--muted);
    font-size: clamp(12px, 0.48vw, 18px);
    line-height: 1.75;
    border-top: 1px solid var(--line);
    padding-top: 20px;
    margin-top: 12px;
  }
  .joining {
    text-align: center;
    padding: 60px 20px;
  }
  .joining .record {
    margin: 0 auto 30px;
  }
  .joining h2 {
    font-size: 36px;
    letter-spacing: -1px;
  }
  .joining p {
    color: var(--muted);
    margin-top: 18px;
  }
  .skip {
    position: fixed;
    top: -100px;
    left: 20px;
    background: #ff263e;
    color: #000;
    padding: 16px;
    z-index: 20;
  }
  .skip:focus {
    top: 15px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
  }
  @media (max-width: 1100px) {
    .game-grid {
      grid-template-columns: minmax(0, 1fr) 240px;
      gap: 24px;
    }
    .stage {
      padding: var(--panel-space);
    }
    .presets {
      grid-template-columns: 1fr;
    }
    button.preset {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 8px;
      align-items: center;
      padding: 16px;
    }
    .preset strong {
      margin: 0;
      font-size: 23px;
    }
    .preset p {
      grid-column: 1/-1;
    }
  }
  @media (min-width: 1200px) {
    /* The video on the left, the answer beside it, so both are in sight at once. */
    .stage.with-video {
      display: grid;
      grid-template: auto repeat(8, auto) 1fr auto / minmax(0, 1.7fr) minmax(300px, 1fr);
      column-gap: clamp(28px, 2.4vw, 64px);
    }
    .stage.with-video > :global(*) {
      grid-column: 2;
    }
    .stage.with-video > .stage-top,
    .stage.with-video > .host-tools {
      grid-column: 1 / -1;
    }
    .stage.with-video > .host-tools {
      grid-row: 11;
    }
    .stage.with-video > :global(.year-video) {
      grid-area: 2 / 1 / 11 / 2;
    }
    /* The same shape as the music page: a line across, then two equal cards. */
    .welcome {
      max-width: none;
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 34ch);
      column-gap: clamp(32px, 4vw, 100px);
      align-items: end;
      padding-top: 0;
    }
    .welcome > h2 {
      margin: 0;
      font-size: clamp(56px, 6.2vw, 184px);
    }
    .welcome .intro {
      font-size: clamp(17px, 1.1vw, 28px);
      line-height: 1.55;
    }
    .welcome > .notice,
    .entry-grid {
      grid-column: 1 / -1;
    }
    .entry-grid {
      max-width: none;
      margin-top: clamp(28px, 3vw, 64px);
    }
    .entry-card h2 {
      font-size: var(--panel-title);
    }
    .entry-card p {
      max-width: 52ch;
    }
    .entry-card input {
      font-size: clamp(16px, 0.65vw, 22px);
      min-height: clamp(48px, 1.8vw, 64px);
    }
  }
  @media (max-width: 800px) {
    .game-grid {
      grid-template-columns: 1fr;
      gap: 32px;
    }
    .welcome {
      padding-top: 0;
    }
    .welcome > h2 {
      font-size: clamp(48px, 9vw, 72px);
      letter-spacing: -0.06em;
    }
    .intro {
      font-size: var(--control-font);
    }
    .entry-grid {
      margin-top: 35px;
    }
    .entry-card {
      padding: var(--panel-space);
    }
    .entry-card + .entry-card {
      padding: var(--panel-space);
    }
    .entry-card h2 {
      font-size: 21px;
    }
    .leaderboard {
      position: static;
      max-width: none;
    }
    .presets {
      grid-template-columns: repeat(3, 1fr);
    }
    button.preset {
      display: block;
      padding: 16px 12px;
    }
    .preset strong {
      margin: 14px 0 8px;
    }
    .preset small {
      display: block;
      margin-top: 8px;
    }
    .preset p {
      font-size: clamp(11px, 0.45vw, 18px);
    }
    .stage h2 {
      font-size: 36px;
    }
    .stage .revealed-title {
      font-size: 45px;
    }
  }
  @media (max-width: 500px) {
    .entry-grid {
      grid-template-columns: 1fr;
    }
    .entry-card,
    .entry-card + .entry-card {
      padding: 26px 20px;
    }
    .entry-card + .entry-card {
      border: 1px solid var(--line);
      border-top: 1px solid #303036;
    }
    .stage {
      padding: 24px 18px;
    }
    .connection {
      margin-left: 12px;
    }
    .stage h2 {
      font-size: 30px;
      letter-spacing: -1px;
    }
    .stage .revealed-title {
      font-size: 38px;
    }
    .presets {
      gap: 7px;
    }
    button.preset {
      padding: 15px 10px;
    }
    .preset > span {
      font-size: clamp(12px, 0.48vw, 18px);
    }
    .preset strong {
      font-size: 22px;
    }
    .preset small {
      font-size: clamp(11px, 0.45vw, 18px);
    }
    .preset p {
      display: none;
    }
    .advanced summary span {
      display: none;
    }
    .round-title {
      gap: 12px;
    }
    .countdown strong {
      font-size: 46px;
    }
    .round-visual {
      margin: 5px 0 22px;
      gap: 16px;
    }
    .record {
      width: 75px;
      height: 75px;
    }
    .record span {
      width: 40px;
      height: 40px;
      font-size: 21px;
    }
    .round-visual .eyebrow {
      font-size: 10px;
    }
    .answer > div {
      flex-wrap: wrap;
    }
    .answer input {
      flex-basis: 100%;
    }
    .answer button {
      width: 100%;
    }
    .round-stats {
      font-size: clamp(11px, 0.45vw, 18px);
    }
    .correct {
      padding: 18px 14px;
      gap: 12px;
    }
    .correct strong {
      font-size: var(--control-font);
    }
    .podium {
      gap: 8px;
    }
    .podium > div {
      padding: 18px 10px;
    }
    .podium strong {
      font-size: 24px;
    }
    .podium h2 {
      font-size: var(--control-font);
    }
    .next {
      width: 100%;
      min-width: 0;
    }
    .round-footer {
      flex-wrap: wrap;
    }
  }
  progress::-webkit-progress-bar {
    background: #343037;
    border-radius: 3px;
  }
  progress::-webkit-progress-value {
    background: #ff263e;
    border-radius: 3px;
  }
  progress::-moz-progress-bar {
    background: #ff263e;
    border-radius: 3px;
  }
  @media (max-width: 500px) {
    .stage-top {
      margin-bottom: 20px;
    }
    .round-visual {
      margin-bottom: 16px;
    }
    .round-visual .record {
      width: 48px;
      height: 48px;
    }
    .round-visual .record span {
      width: 28px;
      height: 28px;
      font-size: 16px;
    }
    .invite summary {
      min-height: 28px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation: none !important;
      transition: none !important;
      scroll-behavior: auto !important;
    }
  }
</style>
