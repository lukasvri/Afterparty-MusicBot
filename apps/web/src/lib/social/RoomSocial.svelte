<script lang="ts">
  import { createRoomSocialClient, type SocialView } from '#lib/social/room-social-client.ts';
  import { time, type Room } from '../../../../../lib/types.ts';
  let { room }: { room: Room } = $props();
  const code = $derived(room.code),
    mode = $derived(room.mode),
    guildId = $derived(room.guildId),
    playbackKey = $derived(room.playbackKey);
  const eligible = $derived(
    Boolean(room.current) && (room.current?.source ?? 'youtube') === 'youtube',
  );
  let open = $state(false),
    text = $state(''),
    notice = $state('');
  let client: ReturnType<typeof createRoomSocialClient> | undefined;
  let view = $state<SocialView>({
    social: null,
    ready: false,
    busy: false,
    canManage: false,
    signIn: false,
    error: '',
  });
  const social = $derived(view.social);
  const disabled = $derived(view.busy || !view.ready || !social?.enabled);
  const invalidText = $derived(!text.trim() || /[\u0000-\u001f\u007f]/.test(text));
  $effect(() => {
    if (!open || !eligible || !playbackKey) return;
    const channel = createRoomSocialClient({ code, mode, guildId, playbackKey });
    client = channel;
    notice = '';
    text = '';
    const unsubscribe = channel.subscribe((value) => {
      view = value;
    });
    const changed = () => channel.reconnect();
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    document.addEventListener('visibilitychange', changed);
    channel.start();
    return () => {
      window.removeEventListener('online', changed);
      window.removeEventListener('offline', changed);
      document.removeEventListener('visibilitychange', changed);
      unsubscribe();
      channel.destroy();
      client = undefined;
      view = {
        social: null,
        ready: false,
        busy: false,
        canManage: false,
        signIn: false,
        error: '',
      };
    };
  });
  async function highlight() {
    if (invalidText || disabled) return;
    if (await client?.act('highlight', { text: text.trim() })) {
      text = '';
      notice = 'Moment saved.';
    }
  }
</script>

{#if eligible}
  <section class="room-social" aria-label="Shared moments">
    <div class="social-heading">
      <div>
        <p class="eyebrow red">TOGETHER, IN THE MOMENT</p>
        <h2>Shared moments</h2>
        <p>Bookmark the best parts of this concert together.</p>
      </div>
      <button class="button secondary" aria-expanded={open} onclick={() => (open = !open)}>
        {open ? 'Close moments' : 'Open moments'}
      </button>
    </div>
    {#if open}
      <div class="social-body">
        <div class="social-meta">
          <span>
            {mode === 'discord' ? 'Shared with this concert' : 'Shared with this room'}
          </span>{#if view.canManage && social}<button
              disabled={view.busy || !view.ready}
              onclick={() => void client?.act('configure', { enabled: !social?.enabled })}
            >
              {social.enabled ? 'Turn off moments and reactions' : 'Turn on moments and reactions'}
            </button>{/if}
        </div>
        {#if !playbackKey}<p class="social-status" role="status">
            Waiting for a shared playback session.
          </p>{:else if view.error}<p class="social-status" role="status">
            {view.error}
            {#if view.signIn}<a href="/api/auth/discord" data-sveltekit-reload>
                Sign in with Discord
              </a>{:else}<button disabled={view.busy} onclick={() => client?.reconnect()}>
                Reconnect moments
              </button>{/if}
          </p>{:else if !social}<p class="social-status" role="status">
            Opening shared moments…
          </p>{/if}
        {#if social}
          {#if !social.enabled}<p class="social-status">
              The host has turned moments and reactions off.
            </p>{/if}
          <p>Save the current shared timestamp with a short note. Links only, no recordings.</p>
          <form
            class="moment-form"
            onsubmit={(event) => {
              event.preventDefault();
              void highlight();
            }}
          >
            <label for="room-moment">What made this moment?</label>
            <div>
              <input
                id="room-moment"
                placeholder="That solo. That crowd. That feeling."
                bind:value={text}
                maxlength="160"
                {disabled}
                required
              /><button class="button primary" disabled={disabled || invalidText}>
                Save this moment
              </button>
            </div>
          </form>
          <ul class="moments">
            {#each [...social.highlights].reverse() as highlight (highlight.id)}<li>
                <a
                  href={`https://www.youtube.com/watch?v=${encodeURIComponent(highlight.videoId)}&t=${Math.floor(highlight.position)}s`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <time>{time(highlight.position)}</time><span>{highlight.text}</span><span
                    class="sr-only"
                  >
                    Opens in a new tab
                  </span>
                </a>{#if view.canManage}<button
                    class="remove-moment"
                    aria-label={`Remove moment: ${highlight.text}`}
                    disabled={view.busy || !view.ready}
                    onclick={() =>
                      void client?.act('remove-highlight', { highlightId: highlight.id })}
                  >
                    Remove
                  </button>{/if}
              </li>{:else}<li class="empty-moments">The best moments deserve a bookmark.</li>{/each}
          </ul>
          <p class="social-footnote" role="status">
            {notice || 'Your music keeps playing.'}
          </p>
        {/if}
      </div>
    {/if}
  </section>
{/if}

<style>
  .room-social {
    margin-top: 28px;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
    overflow: hidden;
  }
  .social-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    padding: 28px;
  }
  .social-heading h2 {
    font-size: 25px;
    line-height: 1.25;
    margin: 10px 0;
    letter-spacing: -0.04em;
  }
  p {
    color: var(--muted);
    font-size: 14px;
    line-height: 1.8;
  }
  .social-heading .eyebrow {
    font-size: 10px;
  }
  .social-heading .button {
    flex-shrink: 0;
  }
  .social-body {
    padding: 0 28px 28px;
  }
  .social-meta button,
  .social-status button,
  .remove-moment {
    min-height: 44px;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 10px 13px;
    background: #1d1c22;
    color: #cfccd6;
    font: inherit;
    font-size: 14px;
  }
  .social-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    font-size: 13px;
    color: var(--muted);
    margin-bottom: 24px;
  }
  .social-meta button,
  .social-status button {
    background: transparent;
  }
  .social-status {
    padding: 16px 0;
  }
  .social-status a {
    text-decoration: underline;
  }
  .social-status button {
    margin-left: 12px;
  }
  .social-footnote {
    border-top: 1px solid var(--line);
    margin-top: 24px;
    padding-top: 18px;
    font-size: 13px;
  }
  .moment-form {
    margin: 22px 0;
  }
  label {
    display: block;
    font-size: 14px;
    color: #d9d6df;
  }
  .moment-form > div {
    display: flex;
    gap: 10px;
    margin-top: 10px;
  }
  input {
    min-width: 0;
    min-height: 44px;
    border: 1px solid #424753;
    border-radius: 10px;
    padding: 10px 13px;
    background: #101216;
    color: white;
    font-size: 14px;
  }
  .moment-form input {
    flex: 1;
    width: 0;
  }
  .moments {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .moments li {
    display: flex;
    align-items: center;
    gap: 12px;
    border-top: 1px solid var(--line);
    padding: 13px 0;
    font-size: 14px;
  }
  .moments a {
    display: flex;
    align-items: center;
    gap: 15px;
    min-width: 0;
    flex: 1;
    padding: 8px 0;
    line-height: 1.7;
  }
  .moments a > span {
    overflow-wrap: anywhere;
  }
  time {
    color: var(--red);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .empty-moments {
    color: var(--muted);
    padding: 22px;
    border: 1px dashed #3a3f4a;
    border-radius: 12px;
    background: #101216;
  }
  @media (max-width: 650px) {
    .social-heading {
      padding: 20px 18px;
      align-items: flex-start;
      gap: 15px;
    }
    .social-heading p:not(.eyebrow) {
      display: none;
    }
    .social-heading h2 {
      font-size: 18px;
    }
    .social-heading .eyebrow {
      font-size: 10px;
    }
    .social-body {
      padding: 0 18px 20px;
    }
    .moment-form > div {
      flex-wrap: wrap;
    }
    .moment-form input {
      flex-basis: 100%;
    }
    .moments li {
      flex-wrap: wrap;
    }
    .moments a {
      flex-basis: 100%;
    }
  }
</style>
