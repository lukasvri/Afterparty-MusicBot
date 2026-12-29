<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import type { Room } from '../../../../../lib/types.ts';
  import {
    SOCIAL_REACTIONS,
    type LiveReaction,
  } from '../../../../../services/core/src/social-protocol.ts';
  import { createReactionSender, type ReactionResult } from './reaction-sender.ts';
  let {
    room,
    onReaction,
  }: {
    room: Room;
    /** Your own press shows at once. The same reaction coming back has the same id. */
    onReaction?: ((reaction: LiveReaction) => void) | undefined;
  } = $props();
  const names = ['Fire', 'Love', 'Applause', 'Rock on', 'Sparkle', 'Celebrate'];
  const answers: Record<ReactionResult, string> = {
    sent: '',
    'sign-in': '',
    busy: 'So much love right now. Try again in a moment.',
    off: 'The host has turned reactions off.',
    failed: 'That one did not get through.',
  };
  const eligible = $derived(
    Boolean(room.current && room.playbackKey) && (room.current?.source ?? 'youtube') === 'youtube',
  );
  /** A phone has one button for them all, and the row opens when it is wanted. */
  let open = $state(false);
  let result = $state<ReactionResult>('sent');
  const send = createReactionSender();
  let last = -Infinity;
  async function react(emoji: string) {
    if (performance.now() - last < 350) return;
    last = performance.now();
    const id = crypto.randomUUID();
    onReaction?.({ id, emoji, at: Date.now() });
    result = await send(room, emoji, id);
  }
</script>

{#if eligible}
  <section class={['reaction-bar', { open }]} aria-label="Reactions">
    <button
      class="toggle on-video"
      aria-label="Reactions"
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      <Icon name="react" size={22} />
    </button>
    <div class="buttons" role="group" aria-label="Send a reaction">
      {#each SOCIAL_REACTIONS as emoji, index}<button
          aria-label={names[index]}
          title={names[index]}
          onclick={() => void react(emoji)}
        >
          <span aria-hidden="true">{emoji}</span>
        </button>{/each}
    </div>
    <p role="status" class={{ empty: result === 'sent' }}>
      {answers[result]}{#if result === 'sign-in'}<a href="/api/auth/discord" data-sveltekit-reload>
          Sign in with Discord
        </a> to react here.{/if}
    </p>
  </section>
{/if}

<style>
  .reaction-bar {
    min-width: 0;
  }
  .buttons {
    display: flex;
    gap: 2px;
  }
  button {
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: var(--control-radius);
    background: transparent;
    font-size: var(--panel-title);
    line-height: 1;
    transition: transform 120ms var(--ease);
  }
  button:hover {
    background: var(--surface-hover);
  }
  button:active {
    transform: scale(1.25);
  }
  .toggle {
    display: none;
  }
  p {
    max-width: 280px;
    margin: 4px 0;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.45;
  }
  p.empty {
    margin: 0;
  }
  a {
    text-decoration: underline;
  }
  /* The parts take their places in the line of the song, see `.song-line` in AppTheme. */
  @media (max-width: 650px), (max-width: 960px) and (max-height: 500px) {
    .reaction-bar {
      display: contents;
    }
    .toggle {
      display: grid;
      place-content: center;
      border: 1px solid transparent;
      color: var(--text);
    }
    .open > .toggle {
      border-color: var(--red);
    }
    .buttons {
      order: 3;
      grid-column: 1 / -1;
      justify-content: space-between;
    }
    .reaction-bar:not(.open) > .buttons {
      display: none;
    }
    p {
      order: 4;
      grid-column: 1 / -1;
      max-width: none;
    }
    /* It stays for a screen reader, which reads only what changes in a place it knows. */
    p.empty {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }
  /* In theater mode one button stands beside the way out or under it, and the row opens below. */
  :global(.theater-mode) .reaction-bar.reaction-bar {
    display: block;
    position: fixed;
    z-index: 102;
    top: calc(var(--exit-top) + var(--under));
    left: calc(var(--exit-left) - var(--exit-size) - 8px + var(--under));
  }
  :global(.theater-mode) .reaction-bar:not(.open) > p,
  :global(.theater-mode) .reaction-bar:not(.open) > .buttons.buttons {
    display: none;
  }
  :global(.theater-mode) .reaction-bar > .buttons.buttons,
  :global(.theater-mode) .reaction-bar > p:not(.empty) {
    position: absolute;
    top: calc(100% + 6px);
    /* Under the two buttons, but never past the left edge of a narrow window. */
    right: calc(min(-1 * var(--exit-size) - 8px, var(--exit-left) - 290px) + var(--under));
    border-radius: var(--radius);
    background: #101114d9;
  }
  :global(.theater-mode) .reaction-bar > p:not(.empty) {
    top: calc(100% + 56px);
    width: 260px;
    margin: 0;
    padding: 10px 14px;
    color: white;
  }
  @media (prefers-reduced-motion: reduce) {
    button:active {
      transform: none;
    }
  }
</style>
