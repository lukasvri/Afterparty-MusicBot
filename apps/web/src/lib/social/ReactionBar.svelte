<script lang="ts">
  import { onMount } from 'svelte';
  import type { Room } from '../../../../../lib/types.ts';
  import { createReactionWindow } from '../../../../../lib/social-reactions.ts';
  import {
    SOCIAL_REACTIONS,
    type LiveReaction,
  } from '../../../../../services/core/src/social-protocol.ts';
  import { createReactionSender, type ReactionResult } from './reaction-sender.ts';
  let {
    room,
    subscribe,
    tv = false,
  }: {
    room: Room;
    subscribe?: (listener: (reaction: LiveReaction) => void) => () => void;
    /** A TV only shows what the others send. */
    tv?: boolean;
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
  let floating = $state<LiveReaction[]>([]);
  let result = $state<ReactionResult>('sent');
  const received = createReactionWindow(() => performance.now());
  const send = createReactionSender();
  const show = (reaction: LiveReaction) => {
    floating = received.merge(floating, [reaction]);
  };
  onMount(() => {
    const stop = subscribe?.(show);
    const timer = setInterval(() => {
      if (floating.length) floating = received.merge(floating, []);
    }, 1000);
    return () => {
      stop?.();
      clearInterval(timer);
    };
  });
  let last = -Infinity;
  async function react(emoji: string) {
    if (performance.now() - last < 350) return;
    last = performance.now();
    const id = crypto.randomUUID();
    // Your own press shows at once. The same reaction coming back has the same id.
    show({ id, emoji, at: Date.now() });
    result = await send(room, emoji, id);
  }
  /** Every device puts the same reaction in the same place. */
  const place = (id: string) => (parseInt(id.slice(0, 4), 16) || 0) % 101;
</script>

{#if eligible}
  <section class={['reaction-bar', { tv }]} aria-label="Reactions">
    {#if !tv}<div class="buttons" role="group" aria-label="Send a reaction">
        {#each SOCIAL_REACTIONS as emoji, index}<button
            aria-label={names[index]}
            title={names[index]}
            onclick={() => void react(emoji)}
          >
            <span aria-hidden="true">{emoji}</span>
          </button>{/each}
      </div>{/if}
    <div class="stage" aria-hidden="true">
      {#each floating as reaction (reaction.id)}<span style:--place={place(reaction.id) / 100}>
          {reaction.emoji}
        </span>{/each}
    </div>
    {#if !tv}<p role="status" class={{ empty: result === 'sent' }}>
        {answers[result]}{#if result === 'sign-in'}<a
            href="/api/auth/discord"
            data-sveltekit-reload
          >
            Sign in with Discord
          </a> to react here.{/if}
      </p>{/if}
  </section>
{/if}

<style>
  .reaction-bar {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    column-gap: 12px;
    padding: 8px clamp(12px, 1.5vw, 26px);
    border-top: 1px solid var(--line);
  }
  .buttons {
    display: flex;
    gap: 2px;
  }
  button {
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    font-size: 23px;
    line-height: 1;
    transition: transform 120ms var(--ease);
  }
  button:hover {
    background: var(--surface-hover);
  }
  button:active {
    transform: scale(1.25);
  }
  .stage {
    position: relative;
    height: 52px;
    overflow: hidden;
  }
  .stage span {
    position: absolute;
    top: 0;
    left: calc(var(--place) * (100% - 1.4em));
    font-size: 26px;
    line-height: 1;
    animation: rise 2.6s ease-out both;
  }
  /* On a TV they float over the foot of the column beside the video and take no space. */
  .reaction-bar.tv {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    display: block;
    padding: 0;
    border: 0;
    pointer-events: none;
  }
  .tv .stage {
    height: calc(26 * var(--u));
  }
  .tv .stage span {
    font-size: calc(7 * var(--u));
  }
  p {
    grid-column: 1 / -1;
    margin: 4px 0;
    color: var(--muted);
    font-size: 13px;
  }
  p.empty {
    margin: 0;
  }
  a {
    text-decoration: underline;
  }
  /* A phone has no room beside the buttons, so they float through the whole row. */
  @media (max-width: 650px) {
    .reaction-bar:not(.tv) {
      position: relative;
      grid-template-columns: minmax(0, 1fr);
    }
    .buttons {
      justify-content: space-between;
    }
    .reaction-bar:not(.tv) .stage {
      position: absolute;
      inset: 0;
      height: auto;
      pointer-events: none;
    }
  }
  @keyframes rise {
    0% {
      transform: translateY(100%) scale(0.6);
      opacity: 0;
    }
    18% {
      transform: translateY(65%) scale(1.15);
      opacity: 1;
    }
    70% {
      opacity: 1;
    }
    100% {
      transform: translateY(-20%) scale(1);
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .stage span {
      top: 25%;
      animation: show 2.6s linear both;
    }
    button:active {
      transform: none;
    }
    @keyframes show {
      0%,
      80% {
        opacity: 1;
      }
      100% {
        opacity: 0;
      }
    }
  }
</style>
