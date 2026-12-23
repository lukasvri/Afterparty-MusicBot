<script lang="ts">
  import { onMount } from 'svelte';
  import type { createRoomClient, RoomClientState } from './room-client.ts';
  import type { Room } from '../../../../../lib/types.ts';
  import { skipVotesNeeded } from '../../../../../services/core/src/protocol.ts';
  import { browserStorage } from '../../../../../lib/browser-storage.ts';
  let {
    room,
    view,
    client,
    invitation = $bindable(),
  }: {
    room: Room;
    view: Pick<RoomClientState, 'busy' | 'connection'>;
    client?: ReturnType<typeof createRoomClient>;
    /** Kept by the room view, because these settings move when the first song starts. */
    invitation: { link: string; error: string };
  } = $props();
  let displayName = $state('');
  onMount(() => {
    displayName = browserStorage.get('afterparty-display-name') ?? '';
  });
  async function invite(type: 'cohost' | 'transfer') {
    invitation = { link: '', error: '' };
    const { code } = room;
    const token = await client?.createInvitation(type);
    if (!token || room?.code !== code) return;
    const url = new URL('/', location.origin);
    url.searchParams.set('room', code);
    url.hash = new URLSearchParams({ host: token }).toString();
    invitation = { link: url.href, error: '' };
    try {
      await navigator.clipboard.writeText(url.href);
    } catch {
      invitation = { link: url.href, error: 'Copy the invitation link below.' };
    }
  }
</script>

<section class="room-settings" aria-labelledby="settings-title">
  <h2 id="settings-title">Make it your room</h2>
  <label for="display-name">Your display name</label>
  <input
    id="display-name"
    maxlength="32"
    bind:value={displayName}
    oninput={() => browserStorage.set('afterparty-display-name', displayName)}
    placeholder="Guest"
  />
  {#if room.isHost}
    <label class="checkbox-label">
      <input
        type="checkbox"
        checked={room.radio !== false}
        disabled={view.busy || view.connection !== 'connected'}
        onchange={(event) => {
          void client?.action('radio', { enabled: event.currentTarget.checked });
        }}
      /> Keep the music going with radio
    </label>
    <p class="permission-note">
      Radio skips declared AI, vlogs and song recreations. Matching music videos are preferred when
      available.
    </p>
    <label class="checkbox-label">
      <input
        type="checkbox"
        checked={room.approvalRequired === true}
        disabled={view.busy || view.connection !== 'connected'}
        onchange={(event) => {
          void client?.action('approval', {
            enabled: event.currentTarget.checked,
          });
        }}
      /> Approve guest requests
    </label>
    <label class="checkbox-label">
      <input
        type="checkbox"
        checked={room.voteOrder === true}
        disabled={view.busy || view.connection !== 'connected'}
        onchange={(event) => {
          void client?.action('vote-order', {
            enabled: event.currentTarget.checked,
          });
        }}
      /> Play the songs with most votes first
    </label>
    {#if room.isOwner}<label class="checkbox-label">
        <input
          type="checkbox"
          checked={room.isPublic === true}
          disabled={view.busy || view.connection !== 'connected'}
          onchange={(event) => {
            void client?.setVisibility(event.currentTarget.checked);
          }}
        /> List this room in Open rooms
      </label>{/if}
    <div class="room-actions">
      <button
        class="button secondary"
        disabled={view.busy || !room.queue.length || view.connection !== 'connected'}
        onclick={() => {
          if (confirm('Clear the upcoming queue?')) void client?.action('clear');
        }}
      >
        Clear queue
      </button>
      <button
        class="button secondary"
        disabled={view.busy || view.connection !== 'connected'}
        onclick={() => {
          void client?.action('undo');
        }}
      >
        Undo queue change
      </button>
    </div>
    {#if room.requests?.length}<h3>Guest requests</h3>
      <ul class="search-results">
        {#each room.requests as video (video.id)}<li>
            <div class="track-info">
              <strong>{video.title}</strong><span>
                {video.requestedBy ?? video.artist}
              </span>
            </div>
            <button
              class="button secondary"
              disabled={view.busy || view.connection !== 'connected'}
              onclick={() => {
                void client?.action('approve', { videoId: video.id });
              }}
            >
              Approve
            </button><button
              class="button secondary"
              disabled={view.busy || view.connection !== 'connected'}
              onclick={() => {
                void client?.action('reject', { videoId: video.id });
              }}
            >
              Reject
            </button>
          </li>{/each}
      </ul>{/if}
  {:else}
    <p class="permission-note">
      The host manages the room. Vote for the next track in the queue or request a skip.
    </p>
    <button
      class="button secondary"
      disabled={view.busy || !room.current || view.connection !== 'connected'}
      onclick={() => {
        void client?.action('skip-vote');
      }}
    >
      Vote to skip ({room.skipVotes ?? 0} of {room.skipVotesNeeded ?? skipVotesNeeded()})
    </button>
    {#if room.approvalRequired}<p class="permission-note">
        Your song requests need host approval.
      </p>{/if}
  {/if}
  {#if room.isOwner}
    <h3>Share hosting</h3>
    <p class="permission-note">
      One-use invitations grant room controls. An ownership transfer gives the recipient full
      ownership when accepted.
    </p>
    <div class="room-actions">
      <button
        class="button secondary"
        disabled={view.busy || view.connection !== 'connected'}
        onclick={() => {
          void invite('cohost');
        }}
      >
        Invite a co-host
      </button><button
        class="button secondary"
        disabled={view.busy || view.connection !== 'connected'}
        onclick={() => {
          if (confirm('Create a link that transfers room ownership when accepted?'))
            void invite('transfer');
        }}
      >
        Transfer ownership
      </button><button
        class="button secondary"
        disabled={view.busy || view.connection !== 'connected'}
        onclick={() => {
          if (confirm('Revoke all co-host access and pending invitations?')) {
            invitation = { link: '', error: '' };
            void client?.revokeHosts();
          }
        }}
      >
        Revoke shared access
      </button>
    </div>
    {#if invitation.link}<label for="invitation-link">Private invitation link</label><input
        id="invitation-link"
        readonly
        value={invitation.link}
        onclick={(event) => event.currentTarget.select()}
      />
      <p role="status">
        {invitation.error || 'Invitation copied. Share privately with the intended person.'}
      </p>{/if}
  {/if}
</section>

<style>
  .room-settings {
    border: 0;
    border-radius: 0;
    background: transparent;
    padding: 22px 0 0;
    display: grid;
    gap: 14px;
    border-top: 1px solid var(--line);
  }
  .room-settings > label:not(.checkbox-label) {
    font-size: 13px;
    color: var(--muted);
    margin-bottom: -6px;
  }
  .room-settings > input {
    width: 100%;
    min-height: 48px;
    border-radius: 10px;
    font-size: 16px;
  }
  .room-settings h3 {
    font-size: 15px;
    margin-top: 12px;
  }
  .room-settings .permission-note {
    font-size: 13px;
    line-height: 1.65;
  }
  .room-settings h2 {
    font-size: 18px;
  }
</style>
