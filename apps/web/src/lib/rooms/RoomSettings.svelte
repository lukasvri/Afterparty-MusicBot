<script lang="ts">
  import { onMount } from 'svelte';
  import type { createRoomClient, RoomClientState } from './room-client.ts';
  import type { Room } from '../../../../../lib/types.ts';
  import { browserStorage } from '../../../../../lib/browser-storage.ts';
  import SettingGroup from '#lib/ui/SettingGroup.svelte';
  import SettingToggle from '#lib/ui/SettingToggle.svelte';
  let {
    room,
    view,
    client,
  }: {
    room: Room;
    view: Pick<RoomClientState, 'busy' | 'connection'>;
    client?: ReturnType<typeof createRoomClient>;
  } = $props();
  const disabled = $derived(view.busy || view.connection !== 'connected');
  let displayName = $state('');
  let invitation = $state({ link: '', error: '' });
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

{#if room.isHost}
  <SettingGroup title="Music">
    <SettingToggle
      label="Keep the music going with radio"
      hint="Plays similar songs when the queue is empty. Skips declared AI, vlogs and song recreations."
      checked={room.radio !== false}
      {disabled}
      onChange={(enabled) => client?.action('radio', { enabled })}
    />
    <SettingToggle
      label="Play the songs with most votes first"
      checked={room.voteOrder === true}
      {disabled}
      onChange={(enabled) => client?.action('vote-order', { enabled })}
    />
    <SettingToggle
      label="Approve guest requests"
      hint="Songs from guests wait above the queue until you say yes."
      checked={room.approvalRequired === true}
      {disabled}
      onChange={(enabled) => client?.action('approval', { enabled })}
    />
  </SettingGroup>
{/if}
<SettingGroup title="People">
  {#if !room.isHost}<p>
      The host controls playback. Everyone can add to the queue.{room.approvalRequired
        ? ' Your song requests need host approval.'
        : ''}
    </p>{/if}
  <label class="field">
    Your display name<input
      id="display-name"
      maxlength="32"
      bind:value={displayName}
      oninput={() => browserStorage.set('afterparty-display-name', displayName)}
      placeholder="Guest"
    />
  </label>
  {#if room.isOwner}
    <SettingToggle
      label="List this room in Open rooms"
      hint="Everybody can find it there and join."
      checked={room.isPublic === true}
      {disabled}
      onChange={(isPublic) => client?.setVisibility(isPublic)}
    />
    <details>
      <summary>Share hosting</summary>
      <p>
        One-use invitations grant room controls. An ownership transfer gives the recipient full
        ownership when accepted.
      </p>
      <div class="buttons">
        <button class="button secondary" {disabled} onclick={() => void invite('cohost')}>
          Invite a co-host
        </button><button
          class="button secondary"
          {disabled}
          onclick={() => {
            if (confirm('Create a link that transfers room ownership when accepted?'))
              void invite('transfer');
          }}
        >
          Transfer ownership
        </button><button
          class="button secondary"
          {disabled}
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
      {#if invitation.link}<label class="field" for="invitation-link">
          Private invitation link<input
            id="invitation-link"
            readonly
            value={invitation.link}
            onclick={(event) => event.currentTarget.select()}
          />
        </label>
        <p role="status">
          {invitation.error || 'Invitation copied. Share privately with the intended person.'}
        </p>{/if}
    </details>
  {/if}
</SettingGroup>

<style>
  /* The whole row can be pressed. */
  summary {
    margin: -14px -16px;
    padding: 14px 16px;
    font-size: 14px;
    font-weight: 600;
    line-height: 1.7;
  }
  details[open] > :global(* + *) {
    margin-top: 12px;
  }
</style>
