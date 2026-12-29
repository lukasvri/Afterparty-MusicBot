<script lang="ts">
  import { onMount } from 'svelte';
  import { SPOTIFY_SONGS, spotifyAddress } from './spotify-connect.ts';
  import type { SpotifyList, SpotifySong, SpotifySource } from './spotify-connect.ts';
  import { message, spotify } from './spotify-session.svelte.ts';
  let {
    clientId,
    disabled,
    onSongs,
  }: {
    clientId: string;
    disabled: boolean;
    onSongs: (songs: SpotifySong[], url: string) => void;
  } = $props();
  type Shelf = 'mine' | 'followed' | 'albums';
  const picks: { kind: 'now' | 'liked' | 'month' | 'year' | 'recent'; name: string }[] = [
    { kind: 'now', name: 'Playing now' },
    { kind: 'liked', name: 'Liked songs' },
    { kind: 'recent', name: 'Recent' },
    { kind: 'month', name: 'Top this month' },
    { kind: 'year', name: 'Top this year' },
  ];
  const nothing: Partial<Record<SpotifySource['kind'], string>> = {
    now: 'Nothing is playing on your Spotify right now.',
    recent: 'Spotify has no songs you played last.',
  };
  let working = $state(false);
  let error = $state('');
  let filter = $state('');
  let wanted = $state<Shelf>('mine');
  const shelves = $derived(
    (
      [
        ['mine', 'Your playlists', spotify.playlists.filter((list) => list.mine)],
        ['followed', 'Followed', spotify.playlists.filter((list) => !list.mine)],
        ['albums', 'Albums', spotify.albums],
      ] as [Shelf, string, SpotifyList[]][]
    ).filter(([, , lists]) => lists.length),
  );
  const shelf = $derived(shelves.find(([key]) => key === wanted) ?? shelves[0]);
  const shown = $derived(
    (shelf?.[2] ?? []).filter((list) =>
      `${list.name} ${list.note}`.toLowerCase().includes(filter.trim().toLowerCase()),
    ),
  );
  async function choose(source: SpotifySource) {
    if (working) return;
    working = true;
    error = '';
    try {
      const songs = await spotify.songs(source);
      if (songs.length) onSongs(songs, spotifyAddress(source));
      else error = nothing[source.kind] ?? 'There are no songs to play here.';
    } catch (failure) {
      // An ended sign-in is told by the session, which outlives this list.
      if (spotify.connected) error = message(failure);
    } finally {
      working = false;
    }
  }
  onMount(() => spotify.start(clientId));
</script>

<section class="connect" aria-label="Spotify" aria-busy={working || spotify.connecting}>
  <div class="head">
    <img src="/spotify-logo.svg" alt="Spotify" width="90" height="27" />
    {#if spotify.connected}
      <button type="button" class="quiet" onclick={() => spotify.disconnect()}>Disconnect</button>
    {:else}
      <button
        type="button"
        disabled={!spotify.ready || spotify.connecting}
        onclick={() => spotify.connect()}
      >
        {spotify.connecting ? 'Connecting…' : 'Connect Spotify'}
      </button>
    {/if}
  </div>
  {#if spotify.connected}
    <div class="picks" role="group" aria-label="Songs from your Spotify">
      {#each picks as pick (pick.kind)}
        <button
          type="button"
          disabled={working || disabled}
          title={pick.kind === 'liked' ? `The newest ${SPOTIFY_SONGS}` : undefined}
          onclick={() => choose({ kind: pick.kind })}
        >
          {pick.name}
        </button>
      {/each}
    </div>
    {#if shelf}
      <div class="shelf-head">
        <div class="shelves" role="group" aria-label="What to show from Spotify">
          {#each shelves as [key, name, lists] (key)}
            <button type="button" aria-pressed={key === shelf[0]} onclick={() => (wanted = key)}>
              {name} <small>{lists.length}</small>
            </button>
          {/each}
        </div>
        {#if shelf[2].length > 12 || filter}
          <input
            type="search"
            bind:value={filter}
            aria-label="Find in your Spotify"
            placeholder="Find by name"
          />
        {/if}
      </div>
      <ul>
        {#each shown as list (list.id)}
          <li>
            <button
              type="button"
              title={list.name}
              disabled={working || disabled}
              onclick={() => choose({ kind: list.kind, id: list.id })}
            >
              {#if list.image}
                <img src={list.image} alt="" loading="lazy" referrerpolicy="no-referrer" />
              {:else}<span class="blank"></span>{/if}
              <span class="name"><strong>{list.name}</strong><small>{list.note}</small></span>
            </button>
          </li>
        {:else}
          <li class="none">Nothing with that name.</li>
        {/each}
      </ul>
    {/if}
  {:else}
    <p>
      Bring your playlists, favorites and saved albums, and save an evening back as a playlist. The
      sign-in stays in this page, and nothing in your Spotify changes unless you press save.
    </p>
  {/if}
  {#if error || spotify.error}<p role="alert" class="error">{error || spotify.error}</p>{/if}
</section>

<style>
  .connect {
    margin: 24px 0;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  p {
    max-width: 74ch;
    margin: 12px 0 0;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.6;
  }
  .error {
    color: #ff9cab;
  }
  button {
    min-height: 44px;
    border: 1px solid transparent;
    border-radius: 10px;
    padding: 8px 14px;
    background: var(--surface-raised);
    color: inherit;
    font-size: 13px;
    font-weight: 550;
  }
  button:hover:not(:disabled) {
    background: var(--surface-hover);
  }
  .quiet,
  .shelves button {
    background: transparent;
    color: var(--muted);
  }
  .picks,
  .shelves {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .picks {
    margin-top: 14px;
  }
  .shelf-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    margin-top: 18px;
  }
  .shelves {
    gap: 2px 18px;
  }
  .shelves button {
    padding-inline: 0;
    border-radius: 0;
  }
  .shelves button:hover:not(:disabled) {
    background: transparent;
    color: var(--text);
  }
  .shelves button[aria-pressed='true'] {
    color: var(--text);
    box-shadow: inset 0 -2px var(--red);
  }
  .shelves small {
    margin-left: 4px;
    color: var(--muted);
    font-weight: 400;
  }
  input {
    flex: 1 1 180px;
    min-width: 0;
    max-width: 320px;
    min-height: 44px;
    padding: 8px 14px;
    color: inherit;
    background: #101216;
    border: 1px solid #424753;
    border-radius: 10px;
    font-size: 16px;
  }
  ul {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(210px, 100%), 1fr));
    gap: 4px;
    max-height: 380px;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: #525662 transparent;
  }
  li button {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 6px;
    background: transparent;
    text-align: left;
  }
  .none {
    padding: 10px 0;
    color: var(--muted);
    font-size: 13px;
  }
  /* Spotify asks for whole covers with corners of this size. */
  li img,
  .blank {
    flex: none;
    width: 52px;
    height: 52px;
    border-radius: 4px;
    object-fit: contain;
    background: var(--surface-raised);
  }
  .name {
    min-width: 0;
  }
  .name :is(strong, small) {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name small {
    margin-top: 3px;
    color: var(--muted);
    font-weight: 400;
  }
</style>
