<script lang="ts">
  import { untrack } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { AWAKE, keepAwake } from '#lib/ui/screen-awake.ts';
  import type { VoiceQuizGame } from '../../../../../services/core/src/quiz-view.ts';
  import { createVoiceGame, type VoiceGameView } from './voice-game-client.ts';

  let { enabled, active = $bindable(false) }: { enabled: boolean; active?: boolean } = $props();
  let view = $state.raw<VoiceGameView>({
    signedIn: null,
    state: null,
    busy: false,
    offline: false,
    error: '',
  });
  let client: ReturnType<typeof createVoiceGame> | undefined;
  let pack = $state('edm'),
    rounds = $state(10),
    now = $state(0),
    loginFailed = $state(false);
  const LENGTHS = [5, 10, 20];
  const PACKS = [
    'Dance and EDM',
    'Pop and rock hits',
    'Norwegian favourites',
    'Songs your server has played',
  ];
  const ENDS = {
    finished: '',
    stopped: 'The game was stopped.',
    silent: 'Nobody answered for three rounds, so the game stopped.',
    source: 'The bot could not get more songs right now.',
  };
  const shared = $derived(view.state),
    game = $derived(shared?.game ?? null),
    playing = $derived(Boolean(game && game.phase !== 'over')),
    left = $derived(game ? Math.max(0, game.endsAt - now) : 0),
    best = $derived(game?.players[0]?.points ?? 0),
    me = $derived(game?.players.findIndex((player) => player.me) ?? -1);
  $effect(() => {
    active = playing;
  });
  // The music is in Discord and the phone only shows buttons, so nothing else keeps it on.
  const awake = $derived(playing ? `${game?.id}.${game?.round}` : '');
  $effect(() => {
    if (awake) return keepAwake(AWAKE.round);
  });
  let section: HTMLElement | undefined,
    inside = false;
  const result = ({ mine }: VoiceQuizGame) =>
    mine?.points
      ? `Right! +${mine.points} points`
      : mine
        ? 'Not this time.'
        : 'You did not answer this one.';
  /** One line for screen readers that is always there, so that new text is read out. */
  const news = $derived(
    !game
      ? ''
      : game.phase === 'loading'
        ? 'Get ready. Finding the first song.'
        : game.phase === 'question'
          ? `Round ${game.round} of ${game.rounds}. Which song is this?`
          : game.phase === 'answer'
            ? `It was ${game.song?.name ?? ''}. ${result(game)}`
            : best
              ? `The game is over. ${game.players[0].name} wins.`
              : 'The game is over.',
  );
  // The buttons of a round are replaced. A keyboard player stays in the game.
  const step = $derived(`${game?.id}.${game?.round}.${game?.phase}`);
  $effect(() => {
    void step;
    if (inside && document.activeElement === document.body)
      section?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  });
  $effect(() => {
    if (game?.phase !== 'question') return;
    const timer = setInterval(() => (now = client?.clock() ?? 0), 100);
    now = client?.clock() ?? 0;
    return () => clearInterval(timer);
  });
  /** "Title · Artist" on two lines. */
  const parts = (label: string) => {
    const at = label.lastIndexOf(' · ');
    return at < 0 ? [label, ''] : [label.slice(0, at), label.slice(at + 3)];
  };
  const start = () => void client?.act('start', { pack, rounds });
  function answer(choice: number) {
    if (!game || game.phase !== 'question' || game.mine || view.busy) return;
    void client?.act('answer', { game: game.id, round: game.round, choice });
  }
  function stop() {
    if (game && confirm('End the game for everybody in the voice channel?'))
      void client?.act('stop', { game: game.id });
  }
  function keys(event: KeyboardEvent) {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.target as HTMLElement).closest?.('input, select, textarea')) return;
    const choice = ['1', '2', '3', '4'].indexOf(event.key);
    if (choice >= 0 && game?.choices[choice]) answer(choice);
  }
  $effect(() => {
    if (enabled) return untrack(connect);
  });
  function connect() {
    loginFailed = new URLSearchParams(location.search).has('login');
    const own = createVoiceGame();
    client = own;
    const stopWatching = own.subscribe((next) => (view = next));
    own.start();
    const visibility = () => own.visibility();
    const awake = () => own.awake();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pointerdown', awake);
    window.addEventListener('keydown', awake);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pointerdown', awake);
      window.removeEventListener('keydown', awake);
      stopWatching();
      own.destroy();
    };
  }
</script>

<svelte:window
  onkeydown={keys}
  onfocusin={(event) => (inside = section?.contains(event.target as Node) ?? false)}
/>

{#snippet chooser(label: string)}
  <fieldset>
    <legend>Songs</legend>
    <div class="chips">
      {#each shared?.packs ?? [] as item (item.id)}<label class={{ chosen: pack === item.id }}>
          <input type="radio" name="voice-pack" value={item.id} bind:group={pack} />{item.name}
        </label>{/each}
    </div>
  </fieldset>
  <fieldset>
    <legend>Rounds</legend>
    <div class="chips">
      {#each LENGTHS as length}<label class={{ chosen: rounds === length }}>
          <input type="radio" name="voice-rounds" value={length} bind:group={rounds} />{length}
        </label>{/each}
    </div>
  </fieldset>
  <button class="go" disabled={view.busy} onclick={start}>
    {view.busy ? 'Starting…' : label}<Icon name="arrow" size={18} />
  </button>
{/snippet}

<section bind:this={section} class={['voice-game', { playing }]} aria-labelledby="voice-game-title">
  <p class="news" role="status">{news}</p>
  {#if view.error}<p class="problem" role="alert">{view.error}</p>{/if}
  {#if view.offline}<p class="problem" role="status">
      No contact with the bot right now. Trying again…
    </p>{/if}
  {#if !shared}
    <div class="pitch">
      <div>
        <span class="step">GUESS THE SONG</span>
        <h2 id="voice-game-title" tabindex="-1">Play with your friends in Discord.</h2>
        <p>
          The bot plays the songs in your voice channel. Answer here or in Discord. The scores are
          the same.
        </p>
        {#if loginFailed}<p class="problem" role="alert">
            The Discord sign-in did not work. Try again.
          </p>{/if}
        <div class="actions">
          {#if view.signedIn === false}<a
              class="go"
              href="/api/auth/discord?to=games"
              data-sveltekit-reload
            >
              Sign in with Discord<Icon name="arrow" size={18} />
            </a><a class="quiet" href="/api/bot/install" data-sveltekit-reload>
              Add the bot to a server
            </a>{:else}<span class="go waiting" role="status">Looking for your game…</span>{/if}
        </div>
      </div>
      <div class="facts">
        <ul>
          {#each PACKS as name}<li>{name}</li>{/each}
        </ul>
        <p>You can also start with <code>/guess start</code> in Discord.</p>
      </div>
    </div>
  {:else if !shared.place}
    <div class="setup">
      <span class="step">SIGNED IN AS {shared.name}</span>
      <h2 id="voice-game-title" tabindex="-1">Join a voice channel in Discord.</h2>
      <p>
        Go to a voice channel on a server with the bot. This page notices by itself, and the sound
        comes from there.
      </p>
      <p class="listening" role="status"><i></i>Waiting for you to join…</p>
      <div class="actions">
        <a class="quiet" href="/api/bot/install" data-sveltekit-reload>Add the bot to a server</a>
        <button class="quiet" disabled={view.busy} onclick={() => void client?.signOut()}>
          Sign out
        </button>
      </div>
    </div>
  {:else if shared.elsewhere}
    <div class="setup">
      <span class="step">{shared.place.server} · {shared.place.channel}</span>
      <h2 id="voice-game-title" tabindex="-1">The bot is in another voice channel.</h2>
      <p>Join the channel where the bot is playing, or start when it is free again.</p>
      <button class="go" disabled={view.busy} onclick={start}>
        Try to start here<Icon name="arrow" size={18} />
      </button>
    </div>
  {:else if !game}
    <div class="setup">
      <span class="step">{shared.place.server} · {shared.place.channel}</span>
      <h2 id="voice-game-title" tabindex="-1">You are in. Pick the songs.</h2>
      <p>Everybody in the voice channel can play, here or with the buttons in Discord.</p>
      {@render chooser('Start the game')}
      <p class="account">Signed in as {shared.name}.</p>
      <button class="quiet" disabled={view.busy} onclick={() => void client?.signOut()}>
        Sign out
      </button>
    </div>
  {:else}
    <div class="table">
      <div class="stage">
        <div class="top">
          <span class="step">
            {game.phase === 'over' ? 'FINAL SCORES' : `${game.pack} · ${shared.place.channel}`}
          </span>
          {#if game.round}<span class="round">Round {game.round} of {game.rounds}</span>{/if}
        </div>
        {#if game.phase === 'loading'}
          <div class="moment">
            <div class="bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
            <h2 id="voice-game-title" tabindex="-1">Get ready.</h2>
            <p>Finding the first song. Listen in the voice channel.</p>
          </div>
        {:else if game.phase === 'over'}
          <h2 id="voice-game-title" tabindex="-1">
            {best ? `${game.players[0].name} wins!` : 'No points this time.'}
          </h2>
          {#if game.end && ENDS[game.end]}<p>{ENDS[game.end]}</p>{/if}
          {@render chooser('Play again')}
        {:else}
          <h2 id="voice-game-title" tabindex="-1">
            {game.phase === 'question' ? 'Which song is this?' : parts(game.song?.name ?? '')[0]}
          </h2>
          {#if game.phase === 'question'}
            <div
              class={['clock', { late: left < 5000 }]}
              role="timer"
              aria-label="Seconds left"
              aria-live="off"
            >
              <span style:width={`${Math.min(100, (left / game.answerMs) * 100)}%`}></span>
              <b>{Math.ceil(left / 1000)}</b>
            </div>
          {:else if game.song}
            <div class="reveal">
              {#if game.song.image}<img src={game.song.image} alt="" referrerpolicy="no-referrer" />
              {/if}
              <div>
                <p class="artist">{parts(game.song.name)[1]}</p>
                <p class="artist">{result(game)}</p>
                <a class="quiet" href={game.song.url} target="_blank" rel="noreferrer">
                  Open the song
                </a>
              </div>
            </div>
          {/if}
          <div class="choices">
            {#each game.choices as choice, i (choice)}
              <button
                class={{
                  mine: game.mine?.choice === i,
                  right: game.right === i,
                  wrong: game.right !== null && game.mine?.choice === i && game.right !== i,
                }}
                disabled={game.phase !== 'question' || Boolean(game.mine) || view.busy}
                aria-pressed={game.mine?.choice === i}
                aria-keyshortcuts={String(i + 1)}
                onclick={() => answer(i)}
              >
                <span class="letter" aria-hidden="true">{i + 1}</span>
                <span><strong>{parts(choice)[0]}</strong><small>{parts(choice)[1]}</small></span>
              </button>
            {/each}
          </div>
          <p class="answered">
            {game.phase === 'answer'
              ? 'The next song is on its way.'
              : game.answered.length
                ? `${game.answered.length} of ${Math.max(game.answered.length, game.listeners)} answered: ${game.answered.join(', ')}`
                : 'The faster you are, the more points you get.'}
          </p>
        {/if}
      </div>
      <aside aria-label="Scores">
        <h3>Scores</h3>
        {#if game.players.length}<ol>
            {#each game.players as player, i (i)}<li class={{ me: player.me }}>
                <span>{i + 1}</span>
                <div>
                  <strong>{player.name}</strong>
                  <i
                    style:width={`${best ? Math.max(2, (player.points / best) * 100) : 2}%`}
                    aria-hidden="true"
                  ></i>
                </div>
                <b>{player.points.toLocaleString('en')}</b>
              </li>{/each}
          </ol>{:else}<p>The first points come after round one.</p>{/if}
        {#if me > 0}<p>
            {(game.players[me - 1].points - game.players[me].points).toLocaleString('en')} points behind
            {game.players[me - 1].name}.
          </p>{/if}
        {#if playing}<button class="quiet" disabled={view.busy} onclick={stop}>
            End game
          </button>{/if}
      </aside>
    </div>
  {/if}
</section>

<style>
  .voice-game {
    position: relative;
    grid-column: 1 / -1;
    margin-top: 40px;
    padding: var(--panel-space);
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    background: var(--surface);
  }
  .voice-game.playing {
    margin-top: 16px;
  }
  h2,
  h3,
  p,
  ul,
  ol {
    margin: 0;
    padding: 0;
  }
  .news {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  h2:focus {
    outline: none;
  }
  h2 {
    margin: 12px 0;
    font-size: var(--panel-title);
    line-height: 1.2;
    letter-spacing: -0.04em;
    overflow-wrap: anywhere;
  }
  p {
    max-width: 620px;
    color: var(--muted);
    font-size: clamp(15px, 0.6vw, 24px);
    line-height: 1.7;
  }
  .step {
    font-size: var(--small-size);
    letter-spacing: 1.8px;
    font-weight: 650;
    line-height: 1.7;
    text-transform: uppercase;
    overflow-wrap: anywhere;
  }
  .pitch {
    display: grid;
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    align-items: center;
    gap: 24px 40px;
  }
  .facts {
    display: grid;
    gap: 16px;
  }
  ul,
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    list-style: none;
  }
  li {
    font-size: var(--control-font);
  }
  .facts li,
  .chips label {
    padding: 8px 14px;
    border: 1px solid var(--line);
    border-radius: 99px;
    font-size: var(--control-font);
  }
  code {
    padding: 2px 7px;
    border-radius: var(--radius-small);
    background: var(--surface-raised);
    color: var(--text);
    white-space: nowrap;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 20px;
    margin-top: 20px;
  }
  .go {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    min-height: var(--control-height);
    padding: 0 20px;
    border: 0;
    border-radius: var(--control-radius);
    background: var(--red);
    color: var(--on-red);
    font: inherit;
    font-size: var(--control-font);
    font-weight: 650;
    text-decoration: none;
    cursor: pointer;
  }
  .go.waiting {
    background: var(--surface-raised);
    color: var(--muted);
    cursor: default;
  }
  .quiet {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    padding: 0;
    border: 0;
    background: none;
    color: var(--muted);
    font: inherit;
    font-size: var(--control-font);
    text-decoration: underline;
    text-underline-offset: 4px;
    cursor: pointer;
  }
  button:disabled {
    cursor: default;
  }
  .go:disabled,
  .quiet:disabled {
    opacity: 0.6;
  }
  .problem {
    margin: 0 0 16px;
    padding: 12px 16px;
    border: 1px solid var(--tint-line);
    border-radius: var(--control-radius);
    background: var(--tint);
    color: var(--text);
  }
  .pitch .problem {
    margin-top: 16px;
  }
  .setup {
    display: grid;
    justify-items: start;
    gap: 4px;
  }
  .account {
    margin-top: 16px;
  }
  .setup .go {
    margin-top: 20px;
  }
  .listening {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 12px;
    color: var(--text);
  }
  .listening i {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--red);
    animation: pulse 1.6s ease-in-out infinite;
  }
  fieldset {
    margin: 20px 0 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  legend {
    margin-bottom: 10px;
    padding: 0;
    font-size: var(--control-font);
    font-weight: 650;
  }
  .chips label {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    cursor: pointer;
  }
  .chips input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }
  .chips label.chosen {
    border-color: var(--red);
    background: rgb(255 61 82 / 14%);
  }
  .chips label:focus-within {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
  .stage .go {
    margin-top: 24px;
  }
  .table {
    display: grid;
    grid-template-columns: minmax(0, 2.2fr) minmax(220px, 1fr);
    gap: 32px;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 16px;
  }
  .round {
    flex: none;
    color: var(--muted);
    font-size: var(--control-font);
  }
  .stage h2 {
    font-size: clamp(28px, 3vw, 56px);
  }
  .clock {
    position: relative;
    height: 36px;
    overflow: hidden;
    border-radius: var(--control-radius);
    background: var(--surface-raised);
  }
  .clock span {
    position: absolute;
    inset: 0 auto 0 0;
    background: var(--tint);
    transition: width 0.1s linear;
  }
  .clock.late span {
    background: var(--red);
  }
  .clock b {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-variant-numeric: tabular-nums;
  }
  .choices {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin: 20px 0 16px;
  }
  .choices button {
    display: flex;
    align-items: center;
    gap: 14px;
    min-height: 84px;
    padding: 12px 16px;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--surface-raised);
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition:
      border-color 0.15s,
      background 0.15s,
      transform 0.15s;
  }
  .choices button:not(:disabled):hover {
    border-color: var(--red);
    transform: translateY(-2px);
  }
  .choices button:disabled {
    opacity: 1;
    color: var(--muted);
  }
  .choices button.mine {
    border-color: var(--text);
    color: var(--text);
  }
  .choices button.right {
    border-color: var(--online);
    background: #6fd6a426;
    color: var(--text);
  }
  .choices button.wrong {
    border-color: var(--red);
    background: var(--tint);
  }
  .choices strong,
  .choices small {
    display: block;
    overflow-wrap: anywhere;
  }
  .choices strong {
    font-size: clamp(16px, 1vw, 26px);
    line-height: 1.3;
  }
  .choices small {
    margin-top: 2px;
    color: var(--muted);
    font-size: clamp(13px, 0.7vw, 20px);
  }
  .letter {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--surface);
    font-weight: 750;
  }
  .right .letter {
    background: var(--online);
    color: var(--on-red);
  }
  .wrong .letter {
    background: var(--red);
    color: var(--on-red);
  }
  .reveal {
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .reveal img {
    width: min(220px, 40%);
    aspect-ratio: 16 / 9;
    object-fit: cover;
    border-radius: var(--control-radius);
  }
  .artist {
    color: var(--text);
    font-weight: 650;
  }
  .moment {
    display: grid;
    justify-items: center;
    padding: 48px 0;
    text-align: center;
  }
  .bars {
    display: flex;
    align-items: end;
    gap: 6px;
    height: 56px;
  }
  .bars i {
    width: 8px;
    height: 100%;
    border-radius: 4px;
    background: var(--red);
    transform-origin: bottom;
    animation: bounce 0.9s ease-in-out infinite alternate;
  }
  .bars i:nth-child(2) {
    animation-delay: -0.5s;
  }
  .bars i:nth-child(3) {
    animation-delay: -0.2s;
  }
  .bars i:nth-child(4) {
    animation-delay: -0.7s;
  }
  .bars i:nth-child(5) {
    animation-delay: -0.35s;
  }
  aside {
    display: grid;
    align-content: start;
    gap: 16px;
    padding-left: 32px;
    border-left: 1px solid var(--line);
  }
  h3 {
    font-size: 18px;
  }
  ol {
    display: grid;
    gap: 14px;
    list-style: none;
  }
  aside li {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
  }
  aside li > span {
    color: var(--muted);
  }
  aside li strong {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  aside li i {
    display: block;
    height: 4px;
    margin-top: 6px;
    border-radius: 2px;
    background: var(--line);
    transition: width 0.5s;
  }
  aside li.me i,
  aside li:first-child i {
    background: var(--red);
  }
  aside li b {
    font-variant-numeric: tabular-nums;
  }
  aside .quiet {
    justify-self: start;
  }
  @keyframes bounce {
    from {
      transform: scaleY(0.2);
    }
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  @media (max-width: 760px) {
    .voice-game {
      margin-top: 24px;
    }
    .pitch,
    .table {
      grid-template-columns: minmax(0, 1fr);
    }
    .choices {
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
    }
    .choices button {
      min-height: 64px;
    }
    aside {
      padding: 24px 0 0;
      border-top: 1px solid var(--line);
      border-left: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bars i,
    .listening i {
      animation: none;
    }
    .choices button,
    .clock span,
    aside li i {
      transition: none;
    }
  }
</style>
