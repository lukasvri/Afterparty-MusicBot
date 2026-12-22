<script lang="ts">
  import { onMount } from 'svelte';
  import {
    SPOTIFY_CHANNEL,
    SPOTIFY_SONGS,
    SpotifyAccount,
    SpotifyExpired,
    spotifyRequest,
    type SpotifyList,
    type SpotifyRequest,
    type SpotifySong,
  } from './spotify-connect.ts';
  let {
    clientId,
    disabled,
    onSongs,
  }: {
    clientId: string;
    disabled: boolean;
    onSongs: (songs: SpotifySong[], url: string) => void;
  } = $props();
  let account: SpotifyAccount | null = null;
  let asked: SpotifyRequest | null = null;
  let connected = $state(false);
  let working = $state(false);
  let ready = $state(false);
  let error = $state('');
  let lists = $state<SpotifyList[]>([]);
  let filter = $state('');
  let channel: BroadcastChannel | undefined;
  const shown = $derived(
    lists.filter((list) => list.name.toLowerCase().includes(filter.trim().toLowerCase())),
  );
  // Browsers only allow a window right after a click, so the address must be ready before it.
  async function prepare() {
    ready = false;
    asked = await spotifyRequest(clientId, location.origin);
    ready = true;
  }
  async function run(work: () => Promise<void>) {
    if (working) return;
    working = true;
    error = '';
    try {
      await work();
    } catch (failure) {
      if (failure instanceof SpotifyExpired) disconnect();
      error = failure instanceof Error ? failure.message : 'Spotify could not be reached.';
    } finally {
      working = false;
    }
  }
  function disconnect() {
    account = null;
    connected = false;
    lists = [];
    filter = '';
    void prepare();
  }
  function connect() {
    if (!asked) return;
    error = '';
    if (!window.open(asked.url, 'afterparty-spotify', 'popup,width=480,height=720'))
      error = 'Your browser blocked the Spotify window. Allow it and try again.';
  }
  const answered = (event: MessageEvent) => {
    const answer = event.data as { state?: unknown; code?: unknown } | null;
    const request = asked;
    if (!request || !answer || answer.state !== request.state) return;
    asked = null;
    void run(async () => {
      try {
        if (typeof answer.code !== 'string') throw new Error('Spotify was not connected.');
        account = await SpotifyAccount.open(clientId, request, answer.code);
        lists = await account.lists();
        connected = true;
      } finally {
        if (!connected) {
          account = null;
          await prepare();
        }
      }
    });
  };
  const choose = (list: SpotifyList | null) =>
    run(async () => {
      const songs = (await account?.songs(list?.id ?? null)) ?? [];
      if (!songs.length) throw new Error('This list has no songs to play.');
      onSongs(
        songs,
        list
          ? `https://open.spotify.com/playlist/${list.id}`
          : 'https://open.spotify.com/collection/tracks',
      );
    });
  onMount(() => {
    channel = new BroadcastChannel(SPOTIFY_CHANNEL);
    channel.addEventListener('message', answered);
    void prepare();
    return () => channel?.close();
  });
</script>

<div class="connect" aria-busy={working}>
  {#if connected}
    <div class="head">
      <h3>Your Spotify</h3>
      <button type="button" onclick={disconnect}>Disconnect</button>
    </div>
    {#if lists.length > 12}
      <input
        type="search"
        bind:value={filter}
        aria-label="Find one of your playlists"
        placeholder="Find a playlist"
      />
    {/if}
    <ul>
      <li>
        <button type="button" disabled={working || disabled} onclick={() => choose(null)}>
          <strong>Liked songs</strong><small>Newest {SPOTIFY_SONGS}</small>
        </button>
      </li>
      {#each shown as list (list.id)}
        <li>
          <button type="button" disabled={working || disabled} onclick={() => choose(list)}>
            <strong>{list.name}</strong><small>{list.count} songs</small>
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <button type="button" disabled={!ready || working} onclick={connect}>
      {working ? 'Connecting…' : 'Connect Spotify'}
    </button>
    <p>Pick from your own playlists and liked songs. The sign-in stays in this page only.</p>
  {/if}
  {#if error}<p role="alert" class="error">{error}</p>{/if}
</div>

<style>
  .connect {
    margin: 18px 0;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  h3 {
    font-size: 16px;
    margin: 0;
  }
  p {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.6;
    margin: 10px 0 0;
  }
  .error {
    color: #ff9cab;
  }
  button {
    min-height: 46px;
    border: 1px solid #3b404c;
    border-radius: 10px;
    padding: 11px 15px;
    background: var(--surface-raised);
    color: inherit;
    font-size: 13px;
    font-weight: 550;
  }
  button:hover:not(:disabled) {
    background: var(--surface-hover);
    border-color: #656571;
  }
  input {
    width: 100%;
    min-height: 46px;
    margin-top: 12px;
    padding: 10px 14px;
    color: inherit;
    background: #101216;
    border: 1px solid #424753;
    border-radius: 10px;
    font-size: 16px;
  }
  ul {
    list-style: none;
    margin: 14px 0 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(210px, 100%), 1fr));
    gap: 8px;
    max-height: 320px;
    overflow-y: auto;
  }
  li button {
    width: 100%;
    text-align: left;
  }
  strong,
  small {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    color: var(--muted);
    font-weight: 400;
    margin-top: 3px;
  }
</style>
