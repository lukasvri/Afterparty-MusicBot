<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import type { createRoomClient } from './room-client.ts';
  import type { Room, Video } from '../../../../../lib/types.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import QueueTrack from '#lib/ui/QueueTrack.svelte';
  import { queueKeys } from './queue-keys.ts';
  import { queueTime } from './queue-time.ts';
  import { skipVotesNeeded } from '../../../../../services/core/src/protocol.ts';
  let {
    room,
    client,
    disabled,
    starters,
  }: {
    room: Room;
    client?: Pick<ReturnType<typeof createRoomClient>, 'playVideo' | 'move' | 'remove' | 'action'>;
    disabled: boolean;
    starters: Snippet;
  } = $props();
  const id = $props.id();
  let panel: HTMLElement;
  const total = $derived(queueTime(room.queue));
  const keys = $derived(queueKeys(room.queue));
  async function act(
    event: MouseEvent,
    video: Video,
    index: number,
    run: () => Promise<boolean> | undefined,
  ) {
    const trigger = event.currentTarget;
    const menu = trigger instanceof HTMLElement ? trigger.closest('details') : null;
    if (disabled) return;
    if (await run()) {
      menu?.removeAttribute('open');
      await tick();
      if (
        !panel?.isConnected ||
        (document.activeElement !== trigger && document.activeElement !== document.body)
      )
        return;
      const rows = [...panel.querySelectorAll<HTMLDetailsElement>('details[data-entry]')];
      const next =
        rows.find((row) => row.dataset.entry === (video.entryId ?? video.id)) ??
        rows[Math.min(index, rows.length - 1)];
      (next?.querySelector('summary') ?? panel.querySelector('h2'))?.focus();
    }
  }
  function closeMenu(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !(event.currentTarget instanceof HTMLElement)) return;
    const menu = event.currentTarget.closest('details');
    if (!menu?.open) return;
    event.preventDefault();
    event.stopPropagation();
    menu.open = false;
    menu.querySelector('summary')?.focus();
  }
</script>

<section class="queue-panel" aria-labelledby={`${id}-title`} bind:this={panel}>
  <div class="section-heading">
    <h2 id={`${id}-title`} tabindex="-1">Up next</h2>
    <div class="queue-size">
      {#if total}<span>{total}</span>{/if}<span class="count">{room.queue.length}</span>
    </div>
  </div>
  {#if room.isHost && room.requests?.length}<section class="requests" aria-label="Guest requests">
      <h3>Guest requests</h3>
      <ul>
        {#each room.requests as video (video.entryId ?? video.id)}<li>
            <div class="track-info">
              <strong>{video.title}</strong><span>{video.requestedBy ?? video.artist}</span>
            </div>
            <button
              class="button secondary"
              disabled={disabled || !client}
              onclick={() => void client?.action('approve', { videoId: video.id })}
            >
              Approve
            </button><button
              class="button secondary"
              disabled={disabled || !client}
              onclick={() => void client?.action('reject', { videoId: video.id })}
            >
              Reject
            </button>
          </li>{/each}
      </ul>
    </section>{/if}
  {#if room.queue.length}
    <ol class="queue-list">
      {#each room.queue as video, index (keys[index])}
        <li>
          {#if room.isHost}
            <details
              class="track-options"
              name={`${id}-options`}
              data-entry={video.entryId ?? video.id}
            >
              <summary
                class="queue-track"
                aria-label={`Track options for ${video.title}`}
                onkeydown={closeMenu}
              >
                <QueueTrack {video} {index} />
                <span class="host-end">
                  {#if room.voteCounts?.[video.id]}<span class="votes">
                      <Icon name="up" size={14} />{room.voteCounts[video.id]}<span class="sr-only">
                        votes
                      </span>
                    </span>{/if}<Icon name="more" />
                </span>
              </summary>
              <div class="track-menu" role="group" aria-label={`Actions for ${video.title}`}>
                <button
                  disabled={disabled || !client}
                  onkeydown={closeMenu}
                  onclick={(event) =>
                    void act(event, video, index, () => client?.playVideo(video.id))}
                >
                  Play now
                </button>
                <button
                  disabled={disabled || !client}
                  onkeydown={closeMenu}
                  onclick={(event) =>
                    void act(event, video, index, () =>
                      client?.action('vote', { videoId: video.id }),
                    )}
                >
                  Vote
                </button>
                <button
                  disabled={disabled || !client || index === 0}
                  onkeydown={closeMenu}
                  onclick={(event) =>
                    void act(event, video, index, () => client?.move(video.id, index - 1))}
                >
                  Move up
                </button>
                <button
                  class="remove"
                  disabled={disabled || !client}
                  onkeydown={closeMenu}
                  onclick={(event) => void act(event, video, index, () => client?.remove(video.id))}
                >
                  Remove
                </button>
              </div>
            </details>
          {:else}
            <div class="queue-track">
              <QueueTrack {video} {index} />
              <button
                class="vote-button"
                aria-label={`Vote for ${video.title}`}
                disabled={disabled || !client}
                onclick={() => void client?.action('vote', { videoId: video.id })}
              >
                <Icon name="up" size={16} />{room.voteCounts?.[video.id] ?? 0}
              </button>
            </div>
          {/if}
        </li>
      {/each}
    </ol>
  {:else}
    <div class="empty-queue">
      <Icon name="music" size={30} />
      <h3>The next track is up to you</h3>
      {@render starters()}
    </div>
  {/if}
  <div class="queue-footer">
    <p>{room.voteOrder ? 'Vote for a song to move it up.' : 'One queue. Everyone in sync.'}</p>
    {#if room.isHost}
      <button
        disabled={disabled || !client || !room.queue.length}
        onclick={() => {
          if (confirm('Clear the upcoming queue?')) void client?.action('clear');
        }}
      >
        Clear queue
      </button>
      <button
        aria-label="Undo queue change"
        disabled={disabled || !client}
        onclick={() => void client?.action('undo')}
      >
        Undo
      </button>
    {:else if room.current}
      <button disabled={disabled || !client} onclick={() => void client?.action('skip-vote')}>
        Vote to skip ({room.skipVotes ?? 0} of {room.skipVotesNeeded ?? skipVotesNeeded()})
      </button>
    {/if}
  </div>
</section>

<style>
  .queue-panel {
    padding: clamp(18px, 1.5vw, 26px);
  }
  .queue-list li {
    display: block;
    padding: 0;
  }
  .queue-track {
    display: grid;
    grid-template-columns: 18px auto minmax(0, 1fr) auto;
    gap: 12px;
    min-height: 72px;
    padding: 12px 0;
    align-items: center;
  }
  .host-end,
  .votes {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .votes {
    color: var(--muted);
    font-size: 13px;
  }
  .queue-size {
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--muted);
    font-size: 13px;
  }
  .track-options {
    min-width: 0;
  }
  .track-options summary {
    cursor: pointer;
    list-style: none;
    border-radius: var(--control-radius);
  }
  .track-options summary::-webkit-details-marker {
    display: none;
  }
  .track-options summary:hover {
    background: var(--surface-raised);
  }
  .track-options summary :global(svg) {
    justify-self: center;
    margin-inline: 12px;
  }
  .track-menu {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 10px;
    background: var(--surface-raised);
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    margin-bottom: 12px;
  }
  .track-menu button {
    flex: 1;
    min-height: 44px;
    padding: 8px 12px;
    background: var(--surface-hover);
    border: 1px solid var(--line);
    color: var(--text);
    border-radius: var(--radius-small);
    font-size: 13px;
    white-space: nowrap;
  }
  .track-menu button:hover {
    border-color: var(--muted);
  }
  .track-menu .remove {
    color: var(--text-soft);
  }
  .empty-queue {
    min-height: 160px;
    padding: 20px 0;
    gap: 14px;
  }
  .queue-footer {
    flex-wrap: wrap;
    margin-top: 16px;
    padding-top: 12px;
  }
  .queue-footer p {
    flex: 1 1 140px;
    line-height: 1.5;
  }
  .queue-footer button {
    min-height: 44px;
    padding: 8px 12px;
    border: 1px solid var(--line);
    background: var(--surface-raised);
    color: var(--text);
    font-size: 13px;
    font-weight: 600;
  }
  .requests {
    margin-bottom: 16px;
    padding: 14px 14px 4px;
    border: 1px solid var(--tint-line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .requests h3 {
    font-size: 14px;
  }
  .requests ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .requests li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 10px 0;
  }
  .requests .track-info {
    flex: 1 0 100%;
  }
  .requests .button {
    flex: 1;
    min-height: 44px;
    padding: 8px 14px;
    font-size: 13px;
  }
</style>
