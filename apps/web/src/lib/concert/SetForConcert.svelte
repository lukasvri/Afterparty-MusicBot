<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import TrackThumbnail from '#lib/ui/TrackThumbnail.svelte';
  import { setById } from '#lib/library/set-index.ts';
  let {
    videoId,
    server,
    ready,
    busy,
    queued,
    onAdd,
    onClose,
  }: {
    videoId: string;
    server?: string;
    /** Afterparty is in a voice channel, so a set can join the queue from here. */
    ready: boolean;
    busy: boolean;
    queued: boolean;
    onAdd: () => Promise<void>;
    onClose: () => void;
  } = $props();
  const set = $derived(setById(videoId));
  const command = $derived(`/concert url:https://www.youtube.com/watch?v=${videoId}`);
  let adding = $state(false);
  let copied = $state(false);
  let failed = $state('');
  async function add() {
    adding = true;
    failed = '';
    try {
      await onAdd();
    } catch (error) {
      failed = error instanceof Error ? error.message : 'The set could not be added. Try again.';
    } finally {
      adding = false;
    }
  }
  async function copy() {
    failed = '';
    try {
      await navigator.clipboard.writeText(command);
      copied = true;
    } catch {
      failed = 'This browser did not copy the command. Select it and copy it yourself.';
    }
  }
</script>

{#if set}
  <section class="set-for-concert" aria-labelledby="set-for-concert">
    <TrackThumbnail image={`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`} />
    <div class="about">
      <h2 id="set-for-concert">{set.artist}</h2>
      <p>{[`${set.eventName} ${set.year}`, set.stage].filter(Boolean).join(' · ')}</p>
      {#if ready}
        <p role="status">
          {queued
            ? 'In the Discord queue.'
            : `Goes last in the queue${server ? ` in ${server}` : ''}.`}
        </p>
      {:else}
        <p>
          Afterparty is not in a voice channel here yet. Join one in Discord and send this command:
        </p>
        <code>{command}</code>
      {/if}
      {#if failed}<p class="failed" role="alert">{failed}</p>{/if}
    </div>
    <div class="actions">
      {#if ready}<button
          class="button primary"
          disabled={busy || adding || queued}
          onclick={() => void add()}
        >
          <Icon name={queued ? 'check' : 'add'} size={18} />{queued
            ? 'Added'
            : adding
              ? 'Adding…'
              : 'Add to Discord queue'}
        </button>{:else}<button class="button primary" onclick={() => void copy()}>
          <Icon name={copied ? 'check' : 'link'} size={18} />{copied ? 'Copied' : 'Copy command'}
        </button>{/if}
      <button class="button secondary" onclick={onClose}>Close</button>
    </div>
  </section>
{/if}

<style>
  .set-for-concert {
    display: grid;
    grid-template-columns: minmax(140px, 220px) minmax(0, 1fr) auto;
    align-items: center;
    gap: 16px clamp(18px, 1.6vw, 32px);
    margin-bottom: 22px;
    padding: var(--panel-space);
    border: 1px solid var(--tint-line);
    border-radius: var(--panel-radius);
    background: linear-gradient(120deg, var(--tint), var(--surface) 65%);
  }
  .set-for-concert > :global(.track-thumbnail) {
    width: 100%;
    border-radius: var(--control-radius);
  }
  .about {
    min-width: 0;
  }
  h2 {
    font-size: var(--panel-title);
    letter-spacing: -0.035em;
    line-height: 1.25;
    overflow-wrap: anywhere;
  }
  p {
    margin-top: 6px;
    color: var(--muted);
    font-size: var(--body-size);
    line-height: 1.5;
  }
  code {
    display: block;
    margin-top: 8px;
    padding: 10px 12px;
    border-radius: var(--radius-small);
    background: var(--surface);
    font-size: 13px;
    line-height: 1.5;
    overflow-wrap: anywhere;
    user-select: all;
  }
  .failed {
    color: var(--red-bright);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  @media (max-width: 900px) {
    .set-for-concert {
      grid-template-columns: 112px minmax(0, 1fr);
      align-items: start;
    }
    .actions {
      grid-column: 1 / -1;
    }
    .actions .button:first-child {
      flex: 1;
    }
  }
</style>
