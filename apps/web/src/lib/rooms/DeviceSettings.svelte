<script lang="ts">
  import SettingGroup from '#lib/ui/SettingGroup.svelte';
  import { browserStorage } from '../../../../../lib/browser-storage.ts';
  import {
    MAX_SYNC_OFFSET_SECONDS,
    readSyncOffset,
    SYNC_MODE_KEY,
    SYNC_OFFSET_KEY,
  } from '../../../../../lib/playback-sync.ts';
  import { playerDiagnostics } from '../../../../../lib/player-diagnostics.ts';
  import type RoomAudio from './RoomAudio.svelte';
  /** What belongs to this phone, computer or TV only. The player itself stays with the video. */
  let {
    player,
    discord = false,
  }: {
    player: Pick<RoomAudio, 'device' | 'resync' | 'reload'>;
    /** The sound comes from Discord, so the video can be moved to match it. */
    discord?: boolean;
  } = $props();
  const device = $derived(player.device());
  let diagnostics = $state<ReturnType<typeof playerDiagnostics> | null>(null);
  const adjust = (value: string) =>
    browserStorage.set(SYNC_OFFSET_KEY, String(readSyncOffset(value)));
</script>

<SettingGroup
  title="This device"
  note="Only for you. The shared music and the queue stay unchanged."
>
  <div>
    <label class="field">
      Synchronization<select
        aria-label="Synchronization mode"
        value={device.syncMode}
        onchange={(event) => browserStorage.set(SYNC_MODE_KEY, event.currentTarget.value)}
      >
        <option value="stable">Stable connection</option><option value="precise">
          Precise alignment
        </option>
      </select>
    </label>
    <p class="below">
      {device.syncMode === 'stable'
        ? 'The video runs undisturbed, with fewer small jumps.'
        : 'Follows the others closely, and may adjust the video more often.'}
    </p>
  </div>
  {#if discord}<div>
      <label class="field" for="local-sync-offset">
        <span class="timing">
          Video timing <output>
            {device.syncOffset > 0 ? '+' : ''}{device.syncOffset.toFixed(1)} s
          </output>
        </span>
      </label>
      <input
        id="local-sync-offset"
        aria-label="Video timing adjustment"
        type="range"
        min={-MAX_SYNC_OFFSET_SECONDS}
        max={MAX_SYNC_OFFSET_SECONDS}
        step="0.1"
        value={device.syncOffset}
        oninput={(event) => adjust(event.currentTarget.value)}
      />
      <p>If the video runs ahead of the sound in Discord, move left.</p>
      <div class="buttons below">
        <button class="button secondary" onclick={() => adjust('0')}>Reset video timing</button>
      </div>
    </div>{/if}
  <div class="buttons">
    <button class="button secondary" disabled={!device.ready} onclick={player.resync}>
      Sync now
    </button>
    <button
      class="button secondary"
      disabled={!device.enabled || device.loading}
      onclick={() => void player.reload()}
    >
      Reload video
    </button>
  </div>
  <details>
    <summary>Choose the video quality</summary>
    <p class="below">
      YouTube chooses the quality by itself. To choose it yourself, point at the video, press the
      gear in its top right corner and then Quality. 1440p and 4K need a fast connection, and this
      device can run a few seconds behind the others while the video loads.
    </p>
  </details>
  <details
    class="playback-diagnostics"
    ontoggle={(event) => {
      diagnostics = event.currentTarget.open ? playerDiagnostics() : null;
    }}
  >
    <summary>Playback diagnostics</summary>
    <p class="below">
      Anonymous counters on this device. No song, room or account details are recorded.
    </p>
    <div class="buttons below">
      <button class="button secondary" onclick={() => (diagnostics = playerDiagnostics())}>
        Refresh diagnostics
      </button>
    </div>
    {#if diagnostics}<pre>{JSON.stringify(diagnostics, null, 2)}</pre>{/if}
  </details>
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
  .below.below {
    margin-top: 10px;
  }
  .timing {
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }
  output {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  pre {
    max-width: 100%;
    margin: 12px 0 0;
    padding: 14px;
    border-radius: var(--control-radius);
    background: var(--surface);
    color: var(--muted);
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
