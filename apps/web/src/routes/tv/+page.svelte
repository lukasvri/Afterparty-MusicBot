<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { request } from '../../../../../lib/browser-api.ts';
  import { enterFullscreen } from '../../../../../lib/fullscreen.ts';

  let code = $state('');
  let problem = $state('');
  let opening = $state(false);
  let ready = $state(false);
  let field = $state<HTMLInputElement>();
  let host = $state('');
  onMount(() => {
    ready = true;
    host = location.host;
    field?.focus();
  });
  /** A whole invitation link works as well as the code in it. */
  function read(text: string) {
    const linked = /[?&]room=([a-z\d]{8})\b/i.exec(text)?.[1];
    return (linked ?? text.replace(/[^a-z\d]/gi, '').slice(0, 8)).toUpperCase();
  }
  async function open(event: SubmitEvent) {
    event.preventDefault();
    if (opening) return;
    problem = '';
    if (code.length !== 8) {
      problem = 'A room code has 8 letters and numbers.';
      field?.focus();
      return;
    }
    opening = true;
    try {
      await request(`/api/rooms/${code}`);
    } catch (error) {
      opening = false;
      problem =
        (error as { status?: number }).status === 404
          ? `There is no room with the code ${code}. Check it on your phone.`
          : 'The room did not answer. Check the connection and try again.';
      field?.focus();
      return;
    }
    // The press still counts, so the room can fill the screen at once where a browser allows it.
    await enterFullscreen(document.documentElement);
    await goto(`/?room=${code}&tv=1`);
  }
</script>

<svelte:head>
  <title>Open a room on a TV · Afterparty</title>
  <meta
    name="description"
    content="Enter a room code, and the TV shows the video with a QR code for everybody's songs."
  />
  <meta property="og:title" content="Open a room on a TV" />
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="tv-entry">
  <a class="wordmark" href="/" aria-label="Afterparty home">
    afterparty<span class="red">.</span>
  </a>
  <main>
    <h1>Enter the room code</h1>
    <p id="code-help">It is under the QR code when you press Invite in the room.</p>
    <!-- Without scripts the same address opens. -->
    <form action="/" method="get" onsubmit={open} novalidate={ready}>
      <input type="hidden" name="tv" value="1" />
      <label class="sr-only" for="tv-code">Room code</label>
      <input
        id="tv-code"
        name="room"
        bind:this={field}
        value={code}
        oninput={(event) => {
          code = read(event.currentTarget.value);
          event.currentTarget.value = code;
          problem = '';
        }}
        placeholder="ABCD1234"
        required
        autocomplete="off"
        autocapitalize="characters"
        spellcheck="false"
        enterkeyhint="go"
        aria-describedby="code-help code-problem"
        aria-invalid={Boolean(problem)}
      />
      <button class="button primary" disabled={opening}>
        {opening ? 'Opening…' : 'Open on this screen'}
      </button>
      <p class="problem" id="code-problem" role="alert">{problem}</p>
    </form>
  </main>
  <p class="hint">
    No room yet? Start one on a phone{host ? ` at ${host}` : ''}.
  </p>
</div>

<style>
  .tv-entry {
    /* The same measure on a phone, a laptop and a television across the room. */
    --size: clamp(16px, min(1.5vw, 2.6vh), 58px);
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    gap: calc(1.5 * var(--size));
    padding: calc(1.6 * var(--size)) max(20px, var(--size));
    background: radial-gradient(ellipse at 50% 45%, #2a0f19 0%, #120d12 42%, #0c0d10 75%);
    color: var(--text);
    text-align: center;
  }
  .wordmark {
    font-size: calc(1.5 * var(--size));
    font-weight: 750;
    letter-spacing: -0.04em;
  }
  main {
    width: 100%;
    max-width: calc(36 * var(--size));
    padding: 0;
  }
  h1 {
    font-size: clamp(32px, calc(3 * var(--size)), 180px);
    font-weight: 750;
    line-height: 1.1;
    letter-spacing: -0.05em;
  }
  p {
    color: var(--muted);
    font-size: var(--size);
    line-height: 1.5;
  }
  #code-help {
    margin-top: calc(0.6 * var(--size));
  }
  form {
    display: grid;
    gap: var(--size);
    margin-top: calc(1.8 * var(--size));
  }
  #tv-code {
    width: 100%;
    height: calc(5.6 * var(--size));
    padding: 0 0 0 0.16em;
    border: 2px solid var(--line-strong);
    border-radius: var(--size);
    background: var(--field);
    color: var(--text);
    font: inherit;
    /* Every other field stays at 16 pixels on a touch screen. */
    font-size: min(12vw, calc(3.6 * var(--size))) !important;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.16em;
    text-align: center;
    text-transform: uppercase;
  }
  #tv-code::placeholder {
    color: #ffffff40;
  }
  #tv-code:focus {
    outline: calc(0.18 * var(--size)) solid var(--red);
    outline-offset: 2px;
  }
  .button {
    min-height: max(56px, calc(3.6 * var(--size)));
    border-radius: var(--size);
    font-size: calc(1.25 * var(--size));
  }
  .button:focus-visible {
    outline: calc(0.18 * var(--size)) solid #fff;
    outline-offset: 3px;
  }
  .problem {
    min-height: 1.5em;
    color: var(--red-bright);
  }
  .hint {
    max-width: 60ch;
    font-size: calc(0.9 * var(--size));
  }
</style>
