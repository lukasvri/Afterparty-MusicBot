<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { publicRoomLink, remoteRoomLink } from './room-links.ts';
  import { concertLink } from '../../../../../services/core/src/concert-links.ts';
  let {
    code,
    tv = false,
    guildId,
    id,
    onClose,
  }: {
    /** A concert is found by its link, so it has no code to type. */
    code?: string;
    /** A TV shows only the code to scan, and nothing to press. */
    tv?: boolean;
    guildId?: string;
    id?: string;
    onClose?: () => void;
  } = $props();
  let copied = $state(false),
    copyFailed = $state(false),
    copying = $state(false),
    canShare = $state(false);
  let panel: HTMLElement;
  let linkInput = $state<HTMLInputElement>();
  let origin = $state(''),
    qr = $state(''),
    failed = $state(false);
  let generation = 0;
  const link = $derived(
    !origin
      ? ''
      : guildId
        ? concertLink(origin, guildId)
        : // People in front of a TV already see and hear the video.
          (tv ? remoteRoomLink : publicRoomLink)(origin, code ?? ''),
  );
  async function copy() {
    if (!link || copying) return;
    const shared = link,
      current = generation;
    copying = true;
    try {
      await navigator.clipboard.writeText(shared);
      if (current === generation) {
        copied = true;
        copyFailed = false;
      }
    } catch {
      if (current === generation) {
        copied = false;
        copyFailed = true;
      }
    } finally {
      copying = false;
    }
  }
  /** The phone's own share sheet. Closing it without a choice is not an error. */
  async function share() {
    try {
      await navigator.share({ url: link });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') await copy();
    }
  }
  $effect(() => {
    linkInput?.focus();
    linkInput?.select();
  });
  onMount(() => {
    origin = location.origin;
    if (tv) return;
    canShare = 'share' in navigator;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'nearest' });
    // The first press after opening is most often the big button.
    const frame = requestAnimationFrame(() =>
      panel.querySelector<HTMLElement>('.primary')?.focus({ preventScroll: true }),
    );
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose?.();
    };
    document.addEventListener('keydown', escape);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', escape);
    };
  });
  onDestroy(() => {
    generation++;
  });
  $effect(() => {
    const current = ++generation;
    qr = '';
    failed = false;
    if (!link) return;
    void import('qrcode')
      .then(({ default: qrcode }) =>
        qrcode.toDataURL(link, {
          // Drawn large enough to stay sharp on a 4K TV.
          width: 720,
          margin: 2,
          errorCorrectionLevel: 'M',
        }),
      )
      .then((value) => {
        if (current === generation) qr = value;
      })
      .catch(() => {
        if (current === generation) failed = true;
      });
  });
</script>

{#snippet scan()}
  <!-- Takes its place at once, so nothing moves when the code is ready. -->
  <div class="qr" data-link={link}>
    {#if qr}<img src={qr} alt="QR code to join this listening room" width="720" height="720" />
    {:else}<p role="status">
        {failed ? 'The QR code could not be drawn.' : 'Preparing QR invitation…'}
      </p>{/if}
  </div>
  <div class="scan-text">
    {#if code}<strong>{code}</strong>{/if}
    <p>{tv ? 'Scan to add your songs' : 'Scan with a phone to join, search and add songs.'}</p>
  </div>
{/snippet}

<section class="room-sharing" aria-label="Room invitation" {id} tabindex="-1" bind:this={panel}>
  {#if tv}
    <div class="invitation">{@render scan()}</div>
  {:else}
    <div class="invitation">
      <header>
        <h2>Invite friends</h2>
        <button class="icon-button" aria-label="Close invitation" onclick={onClose}>
          <Icon name="close" size={18} />
        </button>
      </header>
      <div class="actions">
        {#if canShare}<button class="button primary" disabled={!link} onclick={share}>
            Share
          </button>{/if}
        <button
          class={['button', canShare ? 'secondary' : 'primary']}
          disabled={!link || copying}
          onclick={() => void copy()}
        >
          {copied ? 'Link copied' : 'Copy link'}
        </button>
      </div>
      {#if copyFailed}<div class="by-hand">
          <input
            bind:this={linkInput}
            aria-label="Public room invitation link"
            readonly
            value={link}
            onclick={(event) => event.currentTarget.select()}
          />
          <p role="status">This browser did not let us copy. The link is selected above.</p>
        </div>{/if}
      <p class="sr-only" role="status">{copied ? 'Room link copied.' : ''}</p>
      <div class="scan">{@render scan()}</div>
      {#if code}<p class="on-tv">
          On a TV, open <a href="/tv" target="_blank" rel="noopener">
            {origin.replace(/^https?:\/\//, '')}/tv
          </a> and enter the code.
        </p>{/if}
    </div>
  {/if}
</section>

<style>
  .room-sharing:focus {
    outline: 0;
  }
  .invitation {
    border: 1px solid var(--line);
    border-radius: var(--panel-radius);
    padding: 20px;
    background: var(--surface);
    text-align: center;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: -6px -6px 12px 0;
  }
  h2 {
    margin: 0;
    font-size: 18px;
    letter-spacing: -0.02em;
  }
  .actions {
    display: flex;
    gap: 10px;
  }
  .actions .button {
    flex: 1;
    min-height: 48px;
  }
  .on-tv {
    margin-top: 14px;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .on-tv a {
    color: var(--text);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .by-hand {
    margin-top: 12px;
  }
  .scan {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding-top: 20px;
  }
  .qr {
    display: grid;
    place-items: center;
    width: clamp(120px, 26vh, 200px);
    aspect-ratio: 1;
    overflow: hidden;
    border-radius: var(--radius-small);
  }
  img {
    display: block;
    width: 100%;
    height: auto;
  }
  strong {
    display: block;
    margin: 0 -0.1em 4px 0;
    font-size: 28px;
    line-height: 1.2;
    letter-spacing: 0.1em;
  }
  p {
    margin: 0;
    font-size: 13px;
    line-height: 1.5;
    color: var(--muted);
  }
  input {
    width: 100%;
    min-width: 0;
    margin-bottom: 8px;
    font-size: 13px;
    padding: 10px;
  }
</style>
