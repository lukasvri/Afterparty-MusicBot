<script lang="ts">
  import { onMount } from 'svelte';
  import type { Video } from '../../../../../lib/types.ts';
  import { message, spotify, type SavedList } from './spotify-session.svelte.ts';
  let {
    clientId,
    name,
    videos,
    label = 'Save to Spotify',
  }: { clientId: string; name: string; videos: readonly Video[]; label?: string } = $props();
  let saving = $state(false);
  let done = $state(0);
  let total = $state(0);
  let error = $state('');
  let result = $state<SavedList | null>(null);
  async function save() {
    if (saving) return;
    const chosen = [...videos];
    saving = true;
    error = '';
    result = null;
    done = 0;
    total = chosen.length;
    try {
      result = await spotify.save(name.trim() || 'Our evening', chosen, (count) => (done = count));
    } catch (failure) {
      error = message(failure);
    } finally {
      saving = false;
    }
  }
  onMount(() => spotify.start(clientId));
</script>

{#if spotify.connected || result || error}
  <div class="save">
    {#if spotify.connected}
      <button type="button" disabled={saving || !videos.length} onclick={save}>
        {saving ? `Finding songs, ${done} of ${total}…` : label}
      </button>
    {/if}
    <p role="status">
      {#if result}
        {result.saved}
        {result.saved === 1 ? 'song' : 'songs'} saved in a private playlist.
        <a href={result.url} target="_blank" rel="noopener noreferrer">Open Spotify</a>
      {/if}
    </p>
    {#if error}<p role="alert" class="error">{error}</p>{/if}
    {#if result?.missing.length}
      <details>
        <summary>{result.missing.length} not found on Spotify</summary>
        <ul>
          {#each result.missing as title, index (index)}<li>{title}</li>{/each}
        </ul>
      </details>
    {/if}
  </div>
{/if}

<style>
  .save {
    margin: 12px 0;
  }
  button {
    min-height: 46px;
    border: 1px solid var(--line-strong);
    border-radius: var(--control-radius);
    padding: 11px 15px;
    background: var(--surface-raised);
    color: inherit;
    font-size: 13px;
    font-weight: 550;
  }
  button:hover:not(:disabled) {
    background: var(--surface-hover);
  }
  p {
    margin: 10px 0 0;
    font-size: 13px;
    line-height: 1.6;
  }
  p:empty {
    margin: 0;
  }
  a {
    text-decoration: underline;
  }
  .error {
    color: var(--red-bright);
  }
  details {
    margin-top: 6px;
    color: var(--muted);
    font-size: 13px;
  }
  summary {
    min-height: 32px;
    cursor: pointer;
  }
  ul {
    margin: 0;
    padding-left: 18px;
    line-height: 1.6;
  }
</style>
