<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { browserStorage } from '../../../../../lib/browser-storage.ts';
  import {
    forgetRoom,
    readRecentRooms,
    RECENT_ROOMS_KEY,
    type RecentRoom,
  } from './recent-rooms.ts';
  let { busy, onReturn }: { busy: boolean; onReturn: (code: string) => void } = $props();
  let rooms = $state<RecentRoom[]>([]);
  onMount(() => {
    const read = () => (rooms = readRecentRooms(browserStorage));
    read();
    return browserStorage.subscribe(RECENT_ROOMS_KEY, read);
  });
</script>

{#if rooms.length}
  <section class="recent-rooms" aria-labelledby="recent-rooms-title">
    <h2 id="recent-rooms-title">Your rooms</h2>
    <ul>
      {#each rooms as room (room.code)}
        <li>
          <button
            class="return"
            disabled={busy}
            aria-label={`Return to ${room.name}`}
            onclick={() => onReturn(room.code)}
          >
            <span class="name">{room.name}</span>
            <span class="detail">{room.host ? 'You’re a host' : 'Guest'} · {room.code}</span>
            <Icon name="arrow" size={18} />
          </button>
          <button
            class="icon-button"
            aria-label={`Remove ${room.name} from this list`}
            title="Remove from this list"
            onclick={() => forgetRoom(browserStorage, room.code)}
          >
            <Icon name="close" size={16} />
          </button>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .recent-rooms {
    margin-bottom: clamp(24px, 2.2vw, 56px);
  }
  h2 {
    margin-bottom: 12px;
    font-size: var(--panel-title);
  }
  ul {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr));
    gap: 10px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    min-width: 0;
    padding-right: 6px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  li:hover {
    border-color: var(--tint-line);
  }
  .return {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 14px;
    padding: 13px 8px 13px 18px;
    border: 0;
    border-radius: inherit;
    background: none;
    color: var(--text);
    text-align: left;
  }
  .return :global(svg) {
    grid-area: 1 / 2 / span 2;
    color: var(--red);
  }
  .name {
    overflow: hidden;
    font-weight: 700;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .detail {
    margin-top: 2px;
    color: var(--muted);
    font-size: 13px;
  }
  .icon-button {
    color: var(--muted);
  }
</style>
