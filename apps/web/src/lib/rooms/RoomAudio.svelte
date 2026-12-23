<script lang="ts">
  import { onDestroy, onMount, tick as afterRender, type Snippet } from 'svelte';
  import {
    loadYoutube,
    YOUTUBE_READY_TIMEOUT_MS,
    type Player,
    type PlayerEvent,
  } from '../../../../../lib/youtube-player.ts';
  import {
    calibratedPlaybackPosition,
    sharedSeekPosition,
    canCorrectPlayback,
    MAX_SYNC_OFFSET_SECONDS,
    DEFAULT_SYNC_MODE,
    readSyncMode,
    readSyncOffset,
    createCatchUp,
    createPlaybackCorrection,
    createSilentNudge,
    MAX_NUDGE_SECONDS,
    shouldCorrect,
    syncRecoveryMs,
    transportChanged,
    SYNC_MODE_KEY,
    SYNC_OFFSET_KEY,
    type SyncMode,
  } from '../../../../../lib/playback-sync.ts';
  import {
    createPlayerLead,
    MAX_TRIM_SECONDS,
    PLAYER_LEAD_KEY,
    trimAfterStart,
    type LeadKind,
  } from '../../../../../lib/player-lead.ts';
  import type { Room } from '../../../../../lib/types.ts';
  import Icon from '../ui/Icon.svelte';
  import { coverSource } from '#lib/ui/TrackThumbnail.svelte';
  import { browserStorage } from '../../../../../lib/browser-storage.ts';
  import {
    confirmsPlayerIntent,
    createPlayerIntent,
    refreshQueuedSeek,
    POSITION_ACK_TOLERANCE,
    type PlayerIntent,
    type PlayerIntentReceipt,
  } from './player-intent.ts';
  export type SharedPlayerIntent = PlayerIntent & {
    code: string;
    videoId: string;
    playbackKey?: string;
  };
  import {
    notePlayerError,
    notePlayerEvent,
    playerDiagnostics,
    resetPlayerError,
  } from '../../../../../lib/player-diagnostics.ts';
  import {
    enterFullscreen,
    fullscreenElement,
    leaveFullscreen,
  } from '../../../../../lib/fullscreen.ts';
  import {
    adoptPlayerAudio,
    applyAudioPreferences,
    defaultAudio,
    readAudioPreferences,
    toggleAudioMute,
  } from '../../../../../lib/audio-preferences.ts';
  let audio = $state({ ...defaultAudio });
  let syncOffset = $state(0),
    syncMode = $state<SyncMode>(DEFAULT_SYNC_MODE),
    playerEpoch = $state(0);
  let stage: HTMLDivElement;
  let exitButton = $state<HTMLButtonElement>();
  let fullscreen = $state(false);
  let fullscreenFallback = $state(false);
  /** The row with the way out stands above the video, never on it, and leaves after a while. */
  let exitRow = $state(false);
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  function showExitRow() {
    exitRow = true;
    clearTimeout(exitTimer);
    exitTimer = setTimeout(() => (exitRow = false), 6000);
  }
  $effect(() => {
    // Without the browser's own full screen there may be no Escape key, so the row stays.
    if (!fullscreen || fullscreenFallback) return;
    showExitRow();
    return () => clearTimeout(exitTimer);
  });
  let diagnostics = $state<ReturnType<typeof playerDiagnostics> | null>(null);
  let bufferingAt: number | null = null;
  function saveAudio() {
    browserStorage.set('afterparty-audio', JSON.stringify(audio));
  }
  let audioWriteUntil = 0,
    appliedAudio = '';
  function writePlayerAudio(force = false) {
    if (!ready || !player) return;
    const key = `${generation}:${audio.level}:${audio.muted}:${audio.lastAudible}`;
    if (!force && appliedAudio === key) return;
    appliedAudio = key;
    audioWriteUntil = performance.now() + 1000;
    applyAudioPreferences(player, audio);
  }
  function readPlayerAudio() {
    if (disposed || !ready || !player || performance.now() < audioWriteUntil) return;
    const current = player;
    try {
      const next = adoptPlayerAudio(audio, current.getVolume(), current.isMuted());
      if (current === player && ready && next !== audio) {
        audio = next;
        saveAudio();
      }
    } catch {
      /* Iframe RPC can briefly disappear while a source is replaced. */
    }
  }
  /** Fills the screen with only the video. */
  export async function toggleFullscreen() {
    try {
      if (fullscreen) {
        await leaveFullscreen(stage);
        fullscreenFallback = false;
        fullscreen = false;
      } else {
        fullscreenFallback = !(await enterFullscreen(stage));
        fullscreen = true;
      }
    } catch {
      message = 'Fullscreen is unavailable in this browser.';
    }
  }
  // Move the keyboard along when the button that filled the screen is now hidden behind it.
  $effect(() => {
    if (!fullscreen) return;
    const before = document.activeElement;
    if (!(before instanceof HTMLElement) || before === document.body || stage.contains(before))
      return;
    exitButton?.focus({ preventScroll: true });
    return () => {
      if (before.isConnected) before.focus({ preventScroll: true });
    };
  });
  onMount(() => {
    const read = () => {
      audio = readAudioPreferences(
        browserStorage.get('afterparty-audio'),
        browserStorage.get('afterparty-volume'),
      );
    };
    read();
    const readSync = () => {
      const nextOffset = readSyncOffset(browserStorage.get(SYNC_OFFSET_KEY));
      const adjusted = nextOffset !== syncOffset;
      syncOffset = nextOffset;
      syncMode = readSyncMode(browserStorage.get(SYNC_MODE_KEY));
      if (adjusted && ready) sync(true);
    };
    readSync();
    lead = createPlayerLead(browserStorage.get(PLAYER_LEAD_KEY));
    if (autoStart) void activate();
    const subscriptions = [
      browserStorage.subscribe('afterparty-audio', read),
      browserStorage.subscribe('afterparty-volume', read),
      browserStorage.subscribe(SYNC_OFFSET_KEY, readSync),
      browserStorage.subscribe(SYNC_MODE_KEY, readSync),
    ];
    const changed = () => {
      const active = fullscreenElement(document);
      fullscreen =
        fullscreenFallback || active === stage || Boolean(active && stage.contains(active));
    };
    let waking = '';
    const released = (event: KeyboardEvent) => {
      if (waking && waking === event.key) event.preventDefault();
      waking = '';
    };
    const keyboard = (event: KeyboardEvent) => {
      if (!stage?.getClientRects().length) return;
      if (fullscreen && !fullscreenFallback) {
        const hidden = !exitRow;
        showExitRow();
        // The press that brings the button back must not press it unseen, held down or let go.
        if (/^(Enter| )$/.test(event.key) && (hidden || (event.repeat && waking === event.key))) {
          waking = event.key;
          event.preventDefault();
          return;
        }
      }
      const target = event.target;
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (target instanceof HTMLElement &&
          (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))
      )
        return;
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        void toggleFullscreen();
      } else if (event.key.toLowerCase() === 'm') {
        event.preventDefault();
        audio = toggleAudioMute(audio);
        saveAudio();
      } else if (event.key === 'Escape' && fullscreenFallback) {
        event.preventDefault();
        void toggleFullscreen();
      }
    };
    // The browser ends its own full screen on Back, but knows nothing of the one drawn here.
    const back = () => {
      if (fullscreenFallback) fullscreen = fullscreenFallback = false;
    };
    window.addEventListener('popstate', back);
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('webkitfullscreenchange', changed);
    window.addEventListener('keydown', keyboard);
    window.addEventListener('keyup', released);
    return () => {
      subscriptions.forEach((unsubscribe) => unsubscribe());
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('webkitfullscreenchange', changed);
      window.removeEventListener('keydown', keyboard);
      window.removeEventListener('keyup', released);
      window.removeEventListener('popstate', back);
    };
  });

  let {
    room,
    position,
    playing,
    clock = () => ({ position, playing, startsIn: 0 }),
    autoStart = false,
    remote = false,
    onStart,
    canControl = false,
    canSeek = canControl,
    controlBusy = false,
    onIntent,
    settings,
    settingsLabel = 'Playback settings',
    footer,
    onPlaybackError,
  }: {
    room: Room;
    position: number;
    playing: boolean;
    /** The shared clock at this very moment. The two values above are from the last update. */
    clock?: () => { position: number; playing: boolean; startsIn: number };
    autoStart?: boolean;
    /** The video plays on another screen, and this device only controls the room. */
    remote?: boolean;
    /** Just before this device starts a player of its own. */
    onStart?: () => void;
    canControl?: boolean;
    canSeek?: boolean;
    controlBusy?: boolean;
    onIntent?: (intent: SharedPlayerIntent) => Promise<boolean | PlayerIntentReceipt>;
    settings?: Snippet;
    settingsLabel?: string;
    footer?: Snippet;
    onPlaybackError?: (failed: boolean) => void;
  } = $props();
  let container = $state<HTMLDivElement>();
  const cover = $derived(coverSource(room.current?.image ?? ''));
  let brokenCover = $state('');
  let player: Player | null = null;
  let ready = $state(false),
    loading = $state(false),
    enabled = $state(false),
    message = $state(''),
    failedSource = $state<{ key: string; watchUrl: string | null } | null>(null);
  let disposed = false,
    loaded = '',
    loadedSource = '',
    lastPlaying = false,
    correctedAt = -Infinity,
    settleUntil = 0,
    generation = 0;
  let lead = createPlayerLead();
  // A start or seek on its way. When it is heard, its distance to the shared clock
  // teaches the next one, and a small rest is closed while the ear expects a change.
  const LANDING_MS = 200;
  const READINGS = 8;
  const READING_MS = 50;
  const CHECK_AGAIN_MS = 2500;
  let landing: {
    kind: LeadKind | null;
    key: string;
    at: number;
    tries: number;
    measuring?: boolean;
  } | null = null;
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let followed: Room | null = null;
  /** The room or the listener moved the video, so its start says nothing any more. */
  function forgetLanding() {
    clearTimeout(checkTimer);
    landing = null;
  }
  function land(kind: LeadKind | null, tries = 0) {
    clearTimeout(checkTimer);
    landing = { kind, key: identity(), at: performance.now(), tries };
    // The sooner our own move is confirmed, the sooner a scrub can be told from it.
    for (const ms of [50, 100]) setTimeout(readNativePosition, ms);
  }
  const deviceOffset = () => (room.mode === 'discord' ? syncOffset : 0);
  /** Seconds the video is ahead of the shared clock. */
  function ahead() {
    const now = clock();
    return (
      (player?.getCurrentTime() ?? 0) -
      calibratedPlaybackPosition(room, now.position, syncOffset) +
      now.startsIn / 1000
    );
  }
  /** Where a command given now will be heard in time. */
  function aim(kind: LeadKind) {
    const now = clock();
    return calibratedPlaybackPosition(
      room,
      now.position + Math.max(0, lead.seconds(kind) - now.startsIn / 1000),
      syncOffset,
    );
  }
  function seekInTime(tries = 0) {
    if (!player) return;
    const kind = lead.seekKind(ahead()),
      target = room.current?.live
        ? calibratedPlaybackPosition(room, clock().position, syncOffset)
        : aim(kind);
    command('seek', target);
    player.seekTo(target, true);
    land(kind, tries);
  }
  /** The room plays, or starts so soon that this device has to begin now. */
  function wanted() {
    const now = clock();
    if (now.playing || !now.startsIn) return now.playing;
    if (lastPlaying && loaded === identity()) return true;
    return now.startsIn <= startLeadMs();
  }
  /** How long before the shared start this device has to begin. */
  function startLeadMs() {
    const paused = loadedSource === sourceIdentity() && player?.getPlayerState() === 2;
    return lead.seconds(paused ? 'play' : 'load') * 1000;
  }
  /** Measures a start once it is heard, and once more when the shared clock is exact. */
  function measureLanding(check = false) {
    const mine = landing;
    if (!mine || mine.measuring) return;
    mine.measuring = true;
    let readings: number[] = [],
      rounds = 0;
    const measure = () => {
      if (landing !== mine || disposed || !player) return;
      if (player.getPlayerState() !== 1) {
        mine.measuring = false;
        return;
      }
      // The first position after a start can be an old one, and an advertisement says
      // that it plays while the video stands still. Only a moving time is measured.
      // A scrub is not a late start. Reading it now also drops this measurement.
      readNativePosition();
      if (landing !== mine || !player) return;
      // With a negative offset the first moments of a song have no place to be in.
      if (nativePending || queuedNative.length || clock().position + deviceOffset() < 0) {
        forgetLanding();
        return;
      }
      if (!native.settled(performance.now())) {
        readings = [];
        setTimeout(measure, READING_MS);
        return;
      }
      const reading = ahead();
      if (readings.length && reading < readings.at(-1)! - 0.3) readings = [];
      readings.push(reading);
      if (readings.length < READINGS) {
        setTimeout(measure, READING_MS);
        return;
      }
      // Standing still means falling behind by the whole time that was measured.
      if (readings[0] - reading > (READINGS * READING_MS) / 1500) {
        readings = [];
        if (++rounds < 4) setTimeout(measure, LANDING_MS);
        else landing = null;
        return;
      }
      landing = null;
      if (mine.key !== identity() || localPaused || !wanted() || room.current?.live) return;
      // A player may refresh its position only now and then. The newest reading is right.
      const rest = Math.max(...readings);
      if (mine.kind && !check) {
        lead.learn(mine.kind, rest);
        browserStorage.set(PLAYER_LEAD_KEY, String(lead));
      }
      if (syncMode !== 'precise' || document.hidden) return;
      if (Math.abs(rest) > MAX_TRIM_SECONDS) {
        if (mine.tries >= 2 || !mine.kind || Math.abs(rest) > 5) return;
        const buffered = bufferedAhead();
        if (catchUp.holds(-rest, buffered, performance.now())) return;
        catchUp.jumped(-rest, buffered);
        seekInTime(mine.tries + 1);
        notePlayerEvent('correction');
        correctedAt = performance.now();
        settleUntil = correctedAt + syncRecoveryMs(syncMode);
        return;
      }
      const trim = nudge || nudgeRefused ? null : trimAfterStart(rest);
      if (trim) startNudge(trim, true);
      if (check) return;
      checkTimer = setTimeout(() => {
        if (landing || nudge || disposed) return;
        landing = { ...mine, at: performance.now(), measuring: false };
        measureLanding(true);
      }, CHECK_AGAIN_MS);
    };
    setTimeout(measure, LANDING_MS);
  }
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  function clearStartupTimer() {
    clearTimeout(startupTimer);
    startupTimer = undefined;
  }
  const native = createPlayerIntent();
  const correction = createPlaybackCorrection();
  const catchUp = createCatchUp();
  /** The video runs late, and loads before it jumps. */
  let late = $state(false);
  /** How many seconds behind the room can be made up without leaving what is loaded.
   * A jump aims past the shared position by the time this device needs to land. */
  function bufferedAhead() {
    if (!player || !room.current) return Number.NaN;
    const loaded = player.getVideoLoadedFraction?.();
    if (loaded === undefined) return Number.NaN;
    // YouTube answers NaN when the video has run out of what was loaded.
    const beyond = Number.isFinite(loaded)
      ? loaded * room.current.duration - player.getCurrentTime()
      : 0;
    return beyond - lead.seconds(lead.seekKind(ahead()));
  }
  function forgetLag() {
    correction.forget();
    silentNudge.forget();
    catchUp.forget();
    late = false;
  }
  const silentNudge = createSilentNudge();
  let nudge: {
    rate: number;
    confirmed: boolean;
    trim: boolean;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  // YouTube may refuse a speed change. Seeks then handle every lag as before.
  let nudgeRefused = false;
  function endNudge(complete = false) {
    if (!nudge) return;
    clearTimeout(nudge.timer);
    // An interrupted nudge says nothing about whether YouTube allows it.
    if (complete && !nudge.confirmed && !nudge.trim) nudgeRefused = true;
    nudge = null;
    try {
      player?.setPlaybackRate(1);
    } catch {
      /* A removed iframe no longer has a speed. */
    }
  }
  function startNudge(plan: { rate: number; ms: number }, trim = false) {
    const timer = setTimeout(() => endNudge(true), plan.ms);
    nudge = { rate: plan.rate, confirmed: false, trim, timer };
    player?.setPlaybackRate(plan.rate);
  }
  let localPaused = $state(false);
  // A locked phone pauses the video by itself. Nobody chose that, so offer to go on.
  let pausedAway = $state(false),
    shownAt = -Infinity;
  const away = () => document.hidden || performance.now() - shownAt < 3000;
  let queuedNative = $state<Array<{ identity: string; intent: PlayerIntent; sampledAt: number }>>(
    [],
  );
  let nativePending = $state<{
    identity: string;
    source: string;
    intent: PlayerIntent;
    settled: boolean;
    deadline: number;
    version: number;
    issuedAt: number;
    pausePinned: boolean;
    sharedPosition?: number;
    receiptVersion?: number;
    sharedPlaying: boolean;
    transportSuperseded: boolean;
  } | null>(null);
  const sourceIdentity = () => `${room.code}:${room.current?.id ?? ''}`;
  const identity = () => `${sourceIdentity()}:${room.playbackKey ?? ''}`;
  function command(action: 'load' | 'cue' | 'play' | 'pause' | 'seek', position?: number) {
    if (action !== 'play') endNudge();
    native.command(identity(), action, performance.now(), position);
  }
  function pausePlayer() {
    if (!player) return;
    command('pause');
    player.pauseVideo();
    lastPlaying = false;
  }
  function pauseThisDevice() {
    localPaused = true;
    if (nativePending) nativePending = { ...nativePending, pausePinned: true };
    // A later device pause wins over transport gestures waiting for an older
    // seek receipt. Keep a queued position change without replaying old Play.
    queuedNative = queuedNative.filter((item) => item.intent.action === 'seek');
  }
  function observation(state = player?.getPlayerState() ?? -1) {
    let sourceMatches = false;
    try {
      const url = new URL(player?.getVideoUrl?.() ?? '');
      sourceMatches =
        ['www.youtube.com', 'youtube.com', 'youtu.be'].includes(url.hostname) &&
        (url.searchParams.get('v') ?? url.pathname.slice(1)) === room.current?.id;
    } catch {
      /* Only the loaded, identified video can control shared playback. */
    }
    const iframe = player?.getIframe?.() ?? stage?.querySelector('iframe');
    return {
      identity: identity(),
      state,
      position: player?.getCurrentTime() ?? 0,
      now: performance.now(),
      gesture: Boolean(
        sourceMatches &&
        iframe &&
        document.activeElement === iframe &&
        document.hasFocus() &&
        document.visibilityState === 'visible' &&
        navigator.userActivation?.isActive,
      ),
    };
  }
  async function nativeIntent(intent: PlayerIntent) {
    if (!ready || !player || failedSource || !room.current || loaded !== identity()) return;
    forgetLanding();
    if (intent.action === 'pause') {
      pauseThisDevice();
      pausedAway = Boolean(intent.local) && away();
    }
    if (intent.action === 'play') {
      localPaused = false;
      if (nativePending) nativePending = { ...nativePending, pausePinned: false };
    }
    if (nativePending || controlBusy) {
      if (!intent.local && onIntent && (intent.action === 'seek' ? canSeek : canControl)) {
        // Keep the latest scrub and latest transport intent, in gesture order.
        // A slow receipt must not swallow a newer pause, resume or scrub.
        queuedNative = [
          ...queuedNative.filter(
            (item) => (item.intent.action === 'seek') !== (intent.action === 'seek'),
          ),
          { identity: identity(), intent, sampledAt: performance.now() },
        ];
      }
      return;
    }
    if (
      intent.action === 'seek' &&
      (room.current.live ||
        !Number.isFinite(intent.position) ||
        intent.position! < 0 ||
        intent.position! >= room.current.duration)
    ) {
      sync(true);
      return;
    }
    if (intent.action === 'pause') localPaused = true;
    if (intent.action === 'play') localPaused = false;
    const shared = !intent.local && onIntent && (intent.action === 'seek' ? canSeek : canControl);
    const needed =
      intent.action === 'seek' || (intent.action === 'play' ? !room.playing : room.playing);
    if (!shared || !needed) {
      if (intent.action === 'play' && !playing)
        message = room.playing
          ? 'Waiting for the shared clock.'
          : 'The host has paused shared playback.';
      sync(true);
      return;
    }
    const sharedPosition =
      intent.action === 'seek' ? sharedSeekPosition(room, intent.position!, syncOffset) : undefined;
    const issuedAt = performance.now();
    const pending = {
      identity: identity(),
      source: sourceIdentity(),
      intent,
      settled: false,
      deadline: issuedAt + 40000,
      version: room.version,
      issuedAt,
      pausePinned: false,
      sharedPosition,
      sharedPlaying: room.playing,
      transportSuperseded: false,
    };
    nativePending = pending;
    const epoch = generation;
    message = '';
    let accepted = false;
    let receiptVersion: number | undefined;
    try {
      const result = await onIntent!({
        ...intent,
        ...(intent.action === 'seek' ? { position: sharedPosition } : {}),
        code: room.code,
        videoId: room.current.id,
        playbackKey: room.playbackKey,
      });
      accepted = typeof result === 'boolean' ? result : result.accepted;
      receiptVersion = typeof result === 'boolean' ? undefined : result.version;
    } catch {
      /* The existing client reports the scoped command failure. */
    }
    if (disposed || generation !== epoch || nativePending?.identity !== pending.identity) return;
    if (!accepted) {
      nativePending = null;
      queuedNative = [];
      message = 'The video is following the latest room state. Try the control again.';
    } else nativePending = { ...pending, ...nativePending, settled: true, receiptVersion };
    await afterRender();
    // Reactive sync may already have settled the receipt. A second forced seek
    // would discard the healthy native buffer after the user's own scrub.
    if (!disposed && generation === epoch) sync(!accepted || intent.action !== 'seek');
  }
  function flushNative() {
    if (!ready || !player || nativePending || controlBusy || !queuedNative.length) return;
    const [next, ...rest] = queuedNative;
    queuedNative = rest;
    if (next.identity !== identity() || !room.current) return;
    let intent = next.intent;
    if (intent.action === 'seek') {
      try {
        intent = refreshQueuedSeek(
          intent,
          player.getCurrentTime(),
          performance.now() - next.sampledAt,
          room.current.duration,
        );
      } catch {
        // A temporarily unavailable iframe cannot replace the observed target.
      }
    }
    void nativeIntent(intent);
  }
  function readNativePosition() {
    if (!ready || !player || failedSource || loaded !== identity()) return;
    try {
      const intent = native.time(observation());
      if (intent) void nativeIntent(intent);
    } catch {
      /* A replacing iframe cannot issue a command. */
    }
  }

  function sync(force = false) {
    if (!ready || !player || !room.current) return;
    const localPosition = calibratedPlaybackPosition(room, clock().position, syncOffset);
    const key = identity();
    const source = sourceIdentity();
    const playing = wanted();
    clearTimeout(startTimer);
    const { startsIn } = clock();
    if (!playing && startsIn) startTimer = setTimeout(sync, Math.max(10, startsIn - startLeadMs()));
    // Somebody moved the room. That is no drift, so nothing has to settle first.
    const changed = transportChanged(followed, room);
    // A second move can arrive while the video still buffers for the first.
    const moved =
      changed &&
      room.playing &&
      !nativePending &&
      !controlBusy &&
      !queuedNative.length &&
      loaded === key &&
      [1, 3].includes(player.getPlayerState());
    followed = room;
    if (changed) forgetLanding();
    if (moved) {
      forgetLag();
      force = true;
    }
    // Even an in-flight optimistic scrub must stop when the live lease expires
    // or a newer shared pause arrives. Never let receipt waiting bypass safety.
    if (nativePending && (!playing || localPaused) && player.getPlayerState() === 1) pausePlayer();
    if (!canControl && !canSeek && queuedNative.length) queuedNative = [];
    // Concert receipts do not identify an exact live sequence. A seek preserves
    // playing/paused state, so a change here belongs to newer shared intent.
    // Latch it before receipt completion can release an older queued resume.
    if (
      nativePending?.intent.action === 'seek' &&
      room.mode === 'discord' &&
      room.playing !== nativePending.sharedPlaying &&
      !nativePending.transportSuperseded
    )
      nativePending = { ...nativePending, transportSuperseded: true };
    if (nativePending?.transportSuperseded && queuedNative.length) queuedNative = [];
    if (failedSource?.key === key) return;
    if (native.hasPendingLocalPause()) {
      if (loaded !== key) {
        // A new shared recording must not resume a possible device pause.
        pauseThisDevice();
        native.reset(key);
      } else if (playing) {
        // The provider is already paused. Do not issue play/seek commands while
        // waiting to distinguish a short transition from a media-key pause.
        correction.reset();
        return;
      }
    }
    if (failedSource) {
      failedSource = null;
      message = '';
      resetPlayerError();
      onPlaybackError?.(false);
    }
    let confirmed = false;
    let confirmedSeek = false;
    if (nativePending) {
      const expected =
        nativePending.intent.action === 'seek'
          ? {
              ...nativePending.intent,
              position: calibratedPlaybackPosition(room, nativePending.sharedPosition!, syncOffset),
            }
          : nativePending.intent;
      confirmed = confirmsPlayerIntent(expected, {
        version: room.version,
        previousVersion: nativePending.version,
        playing: room.playing,
        position: localPosition,
        elapsed: room.buffering ? 0 : performance.now() - nativePending.issuedAt,
      });
      // A successful seek may create a new clock instance for this same video.
      // Keep its pending receipt until both it and the matching timeline arrive.
      if (
        nativePending.identity !== key &&
        !(nativePending.intent.action === 'seek' && nativePending.source === source && confirmed)
      ) {
        nativePending = null;
        queuedNative = [];
      }
    }
    if (nativePending) {
      if (!nativePending.settled || controlBusy) {
        correction.reset();
        return;
      }
      const superseded =
        nativePending.transportSuperseded ||
        (nativePending.receiptVersion !== undefined
          ? room.version > nativePending.receiptVersion
          : !confirmed && room.mode !== 'discord' && room.version > nativePending.version);
      if (!confirmed && !superseded && performance.now() < nativePending.deadline) return;
      if (confirmed && nativePending.intent.action !== 'seek' && !nativePending.pausePinned)
        localPaused = false;
      if (superseded) {
        queuedNative = [];
        message = 'Another playback change arrived. Following the latest room state.';
      } else if (!confirmed) {
        if (nativePending.intent.action === 'seek') localPaused = true;
        message = 'Shared playback has not caught up. Try Sync now in playback settings.';
      }
      confirmedSeek = confirmed && nativePending.intent.action === 'seek';
      if (confirmedSeek && !superseded && nativePending.source === source) {
        // Our confirmed seek can replace the clock instance for this recording.
        // Keep newer gestures waiting behind it scoped to that accepted timeline.
        const previousIdentity = nativePending.identity;
        queuedNative = queuedNative.map((item) =>
          item.identity === previousIdentity ? { ...item, identity: key } : item,
        );
      }
      nativePending = null;
      if (confirmedSeek) {
        land(null);
        forgetLag();
        correctedAt = performance.now();
        settleUntil = correctedAt + syncRecoveryMs(syncMode);
        force = false;
        const next = queuedNative[0];
        if (
          next?.identity === key &&
          next.intent.action === 'seek' &&
          canSeek &&
          loadedSource === source
        ) {
          // The iframe already holds the newer native seek. Submit it before
          // resuming or aligning the player to the older acknowledged position.
          loaded = key;
          flushNative();
          if (nativePending) return;
        }
      }
    }
    const audible = playing && !localPaused;
    if (!audible) {
      late = false;
      catchUp.stalled();
    }
    const playerState = player.getPlayerState();
    // A cued video needs one start command with the current position. Playing
    // and then seeking while YouTube opens the source can stall the start.
    const startFromCue = audible && !lastPlaying && (playerState === 5 || playerState === -1);
    if (loaded !== key || startFromCue) {
      forgetLag();
      correctedAt = -Infinity;
      const replaced = loadedSource !== source;
      loaded = key;
      loadedSource = source;
      writePlayerAudio(true);
      if (replaced || startFromCue || (!audible && playerState === 5)) {
        // A cued, never-started video needs cueVideoById to remain inaudible.
        const startSeconds = audible && !room.current.live ? aim('load') : localPosition;
        const video = { videoId: room.current.id, startSeconds };
        command(audible ? 'load' : 'cue', startSeconds);
        if (audible) {
          player.loadVideoById(video);
          land('load');
        } else player.cueVideoById(video);
      } else {
        // Seeking the existing recording must not replace its native video view.
        if (
          !confirmedSeek ||
          Math.abs(player.getCurrentTime() - localPosition) > POSITION_ACK_TOLERANCE
        ) {
          if (audible) seekInTime();
          else {
            command('seek', localPosition);
            player.seekTo(localPosition, true);
          }
        }
        if (!audible) pausePlayer();
        else if (player.getPlayerState() !== 1) {
          command('play');
          player.playVideo();
        }
      }
      lastPlaying = audible;
      settleUntil = performance.now() + syncRecoveryMs(syncMode);
      return;
    }
    if (audible !== lastPlaying || (force && !audible && player.getPlayerState() === 1)) {
      const state = player.getPlayerState();
      const resumed = audible && state !== 1;
      if (resumed) {
        // Stopped at the shared position, it only has to start. Otherwise it moves first.
        if (!room.current.live && Math.abs(ahead()) > 0.5) seekInTime();
        else land('play');
        command('play');
        player.playVideo();
      } else if (!audible && state !== 2) {
        pausePlayer();
      }
      lastPlaying = audible;
      if (resumed) {
        settleUntil = performance.now() + syncRecoveryMs(syncMode);
        return;
      }
      force = true;
    }
    const now = performance.now();
    if (landing && (!audible || landing.key !== key)) landing = null;
    if (landing && !force) {
      // Not every seek reports a new state. The video plays, so it can be measured.
      if (now - landing.at > 1500 && player.getPlayerState() === 1) measureLanding();
      if (now - landing.at < 10000) {
        correction.reset();
        return;
      }
      landing = null;
    }
    if (nudge?.trim && !force) {
      correction.reset();
      return;
    }
    const correctable =
      !localPaused &&
      (moved || canCorrectPlayback(player.getPlayerState(), audible, now, settleUntil, force));
    if (correctable && audible) correction.observe(-ahead(), now, syncMode);
    if (!correctable || !audible || room.current.live) correction.reset();
    if (force) {
      catchUp.forget();
      late = false;
    } else if (correctable && audible && !room.current.live) {
      late = catchUp.holds(-ahead(), bufferedAhead(), now, syncMode === 'stable' ? 1.5 : 0.35);
      if (late) correction.reset();
    }
    // Only an unheard video may change speed. A hidden tab cannot time its end.
    const silent =
      audible &&
      correctable &&
      !force &&
      !room.current.live &&
      !nudgeRefused &&
      syncMode === 'precise' &&
      audio.muted &&
      player.isMuted() &&
      !document.hidden;
    if (!silent) {
      endNudge();
      silentNudge.reset();
    } else if (nudge) {
      correction.reset();
      return;
    } else {
      const drift = localPosition - player.getCurrentTime();
      const plan = silentNudge.plan(drift, now);
      if (plan) startNudge(plan);
      if (Math.abs(drift) <= MAX_NUDGE_SECONDS) {
        correction.reset();
        return;
      }
    }
    if (
      !room.current.live &&
      correctable &&
      !(audible && late) &&
      (audible
        ? correction.shouldCorrect(
            localPosition,
            player.getCurrentTime(),
            now,
            correctedAt,
            force,
            syncMode,
          )
        : shouldCorrect(localPosition, player.getCurrentTime(), now, correctedAt, force, syncMode))
    ) {
      // The viewer may have scrubbed since the last position sample. Share that
      // jump before treating it as drift. A forced sync follows the room instead.
      const scrub = force && !moved ? null : native.time(observation());
      if (scrub) {
        void nativeIntent(scrub);
        return;
      }
      // seekTo starts playback from a cued state. Re-cue a paused target so a
      // clock correction never masquerades as a deliberate native Play action.
      if (!audible && player.getPlayerState() !== 2) {
        command('cue', localPosition);
        player.cueVideoById({ videoId: room.current.id, startSeconds: localPosition });
      } else if (audible) {
        if (!force) catchUp.jumped(-ahead(), bufferedAhead());
        seekInTime();
      } else {
        command('seek', localPosition);
        player.seekTo(localPosition, true);
      }
      notePlayerEvent('correction');
      correctedAt = now;
    }
  }

  async function activate() {
    if (disposed) return;
    message = '';
    pausedAway = false;
    if (player && ready) {
      localPaused = false;
      if (wanted() && player.getPlayerState() !== 1) {
        command('play');
        player.playVideo();
      }
      sync(true);
      return;
    }
    if (player && !loading) {
      await reload();
      return;
    }
    if (loading) return;
    if (!enabled) onStart?.();
    loading = true;
    const current = ++generation;
    startupTimer = setTimeout(() => {
      if (disposed || current !== generation || ready) return;
      clearStartupTimer();
      generation++;
      loading = false;
      const previous = player;
      player = null;
      try {
        previous?.destroy();
      } catch {
        /* Replacing the mount also retires an unresponsive iframe. */
      }
      playerEpoch++;
      onPlaybackError?.(true);
      message = 'The video player did not respond. Enable audio to try again.';
    }, YOUTUBE_READY_TIMEOUT_MS);
    resetPlayerError();
    onPlaybackError?.(false);
    try {
      await loadYoutube();
      if (disposed || current !== generation || !container || !window.YT) return;
      enabled = true;
      player = new window.YT.Player(container, {
        width: '100%',
        height: '100%',
        playerVars: { playsinline: 1, controls: 1, disablekb: 0, rel: 0, origin: location.origin },
        events: {
          onReady: () => {
            if (!disposed && current === generation) {
              clearStartupTimer();
              ready = true;
              loading = false;
              sync(true);
            }
          },
          onAutoplayBlocked: () => {
            if (!disposed && current === generation)
              message = 'Your browser paused audio. Press Enable audio to listen.';
          },
          onError: (event: PlayerEvent) => {
            if (disposed || current !== generation) return;
            clearStartupTimer();
            loading = false;
            const code = Number(event.data),
              track = room.current;
            const watchUrl =
              (code === 101 || code === 150) &&
              track &&
              (track.source ?? 'youtube') === 'youtube' &&
              /^[A-Za-z0-9_-]{11}$/.test(track.id)
                ? `https://www.youtube.com/watch?v=${track.id}`
                : null;
            failedSource = { key: identity(), watchUrl };
            nativePending = null;
            queuedNative = [];
            onPlaybackError?.(true);
            notePlayerError(code);
            message = watchUrl
              ? 'YouTube restricts embedded playback for this video.'
              : 'This source cannot play here. Try the next track or add another song.';
          },
          onPlaybackRateChange: (event: PlayerEvent) => {
            if (
              !disposed &&
              current === generation &&
              typeof event.data === 'number' &&
              event.data !== 1
            ) {
              if (nudge?.rate === event.data) nudge.confirmed = true;
              else player?.setPlaybackRate(1);
            }
          },
          onStateChange: (event: PlayerEvent) => {
            if (disposed || current !== generation || failedSource?.key === identity()) return;
            if (typeof event.data !== 'number' || !Number.isFinite(event.data)) return;
            const recoveredFromBuffer = bufferingAt !== null && event.data === 1;
            if (event.data !== 1) endNudge();
            else if (landing) measureLanding();
            if (event.data === 3 && bufferingAt === null) {
              bufferingAt = performance.now();
              catchUp.stalled();
              notePlayerEvent('buffer-start');
            } else if (event.data !== 3 && bufferingAt !== null) {
              notePlayerEvent('buffer-end', performance.now() - bufferingAt);
              bufferingAt = null;
              settleUntil = performance.now() + syncRecoveryMs(syncMode);
            }
            // Only a freshly activated, focused current iframe can issue a shared intent.
            const value = observation(event.data);
            if (player?.getPlayerState() === event.data) {
              // Native scrubbing usually emits BUFFERING/PLAYING before the next
              // position sample. Use that event immediately; periodic sampling
              // remains the fallback for seeks without a state transition.
              const positionIntent = native.time(value);
              const intent = positionIntent ?? native.state(value);
              if (positionIntent) native.state(value);
              if (
                intent &&
                !(
                  intent.action === 'play' &&
                  recoveredFromBuffer &&
                  nativePending?.intent.action === 'seek'
                )
              ) {
                void nativeIntent(intent);
                if (
                  event.data === 1 &&
                  (!wanted() || localPaused) &&
                  player?.getPlayerState() === 1
                ) {
                  pausePlayer();
                }
                return;
              }
            }
            if (event.data === 1 && (!wanted() || localPaused) && player?.getPlayerState() === 1) {
              pausePlayer();
            }
          },
          // Core, or the D1 room handler, advances the shared queue. A delayed
          // browser ENDED callback must never skip a newer playback instance.
        },
      });
    } catch {
      if (!disposed && current === generation) {
        clearStartupTimer();
        onPlaybackError?.(true);
        message = 'The audio source could not load. Check your connection and try again.';
        loading = false;
      }
    }
  }

  function adjustOffset(value: string) {
    browserStorage.set(SYNC_OFFSET_KEY, String(readSyncOffset(value)));
  }
  async function reload() {
    if (!enabled || loading || disposed) return;
    clearStartupTimer();
    endNudge();
    nudgeRefused = false;
    generation++;
    ready = false;
    const previous = player;
    player = null;
    try {
      previous?.destroy();
    } catch {
      /* The keyed mount also removes the previous iframe. */
    }
    loaded = '';
    loadedSource = '';
    failedSource = null;
    onPlaybackError?.(false);
    nativePending = null;
    queuedNative = [];
    native.reset('');
    forgetLag();
    correctedAt = -Infinity;
    settleUntil = 0;
    landing = null;
    bufferingAt = null;
    playerEpoch++;
    await afterRender();
    if (!disposed) await activate();
  }

  $effect(() => {
    void position;
    void playing;
    void room;
    void syncMode;
    void controlBusy;
    void queuedNative;
    void nativePending;
    if (ready) sync();
    flushNative();
  });
  $effect(() => {
    void audio;
    if (ready) writePlayerAudio();
  });
  $effect(() => {
    if (!ready) return;
    const timer = setInterval(() => {
      readPlayerAudio();
      readNativePosition();
    }, 250);
    return () => clearInterval(timer);
  });
  /** Nothing to tell: small screens and a TV then leave the status line out. */
  const well = $derived(
    !failedSource &&
      (!enabled || Boolean(nativePending) || (ready && !localPaused && (playing || room.playing))),
  );
  onDestroy(() => {
    disposed = true;
    clearTimeout(startTimer);
    clearTimeout(checkTimer);
    endNudge();
    clearStartupTimer();
    onPlaybackError?.(false);
    generation++;
    try {
      player?.destroy();
    } catch {
      /* Removing the stage ends a stale iframe context. */
    }
    player = null;
  });
</script>

<svelte:document
  onvisibilitychange={() => {
    if (!document.hidden) shownAt = performance.now();
  }}
/>

<div class="player-area">
  <div
    class={[
      'audio-stage',
      {
        enabled,
        fullscreen,
        'fullscreen-fallback': fullscreenFallback,
        'exit-row': fullscreen && (exitRow || fullscreenFallback),
      },
    ]}
    bind:this={stage}
  >
    {#key playerEpoch}<div class="player-mount"><div bind:this={container}></div></div>{/key}
    {#if fullscreen}<button
        class="button secondary exit-fullscreen"
        bind:this={exitButton}
        onclick={() => {
          void toggleFullscreen();
        }}
      >
        Exit fullscreen
      </button>{/if}
    {#if !enabled}
      <div class="audio-prompt">
        {#if cover && brokenCover !== cover}
          <img
            class="backdrop"
            src={cover}
            alt=""
            decoding="async"
            referrerpolicy="no-referrer"
            onerror={() => (brokenCover = cover)}
          />
          <img class="cover" src={cover} alt="" decoding="async" referrerpolicy="no-referrer" />
        {:else}
          <div class="record" aria-hidden="true"><span>ap<span class="red">.</span></span></div>
        {/if}
        <button class="button primary" onclick={activate} disabled={loading}>
          <Icon name="headphones" />{loading
            ? 'Connecting audio…'
            : remote
              ? 'Watch here too'
              : 'Enable room audio'}
        </button>
        <p>
          {remote
            ? 'This is a remote. The video plays on the other screen.'
            : 'Listen together. Audio starts when you choose.'}
        </p>
      </div>
    {/if}
  </div>
  {#if pausedAway && localPaused && playing && !message}
    <div class="audio-message" role="status">
      <p>The video was paused while this page was in the background.</p>
      <button class="button secondary" onclick={activate}>Continue listening</button>
    </div>
  {/if}
  {#if message}
    <div class="audio-message" role="status">
      <p>{message}</p>
      {#if failedSource?.key === identity() && failedSource.watchUrl}
        <a
          class="button secondary"
          href={failedSource.watchUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Watch on YouTube
        </a>
      {:else}
        <button class="button secondary" onclick={activate}>Enable audio</button>
      {/if}
    </div>
  {/if}
</div>
<div class={['player-status', { well }]} role="status">
  <span
    class={['status-dot', { online: enabled && ready && !failedSource && playing && !localPaused }]}
  ></span>
  <span>
    {!enabled
      ? loading
        ? 'Starting video…'
        : 'Audio is off on this device'
      : failedSource
        ? 'This video is unavailable on this device'
        : !ready
          ? 'The video player is unavailable'
          : nativePending
            ? 'Updating shared playback…'
            : localPaused
              ? 'Paused on this device'
              : playing
                ? late
                  ? 'A little behind while the video loads'
                  : 'Following the shared clock'
                : room.playing
                  ? 'Waiting for the shared clock'
                  : 'Shared playback is paused'}
  </span>
  <span class="control-scope">
    {!enabled
      ? 'Enable audio to use the video controls'
      : canControl
        ? canSeek
          ? 'Your YouTube controls update the room'
          : 'Play and pause update the concert; seeking is local'
        : 'Volume and pause are local to you'}
  </span>
</div>
{@render footer?.()}
<details class="local-sync">
  <summary>{settingsLabel}</summary>
  <div class="settings-content">
    <div class="device-settings">
      <section class="setting-card" aria-label="Video and sound">
        <h3>Video &amp; sound</h3>
        <p>Use YouTube’s controls for playback, volume, quality, captions and fullscreen.</p>
        <p class="setting-hint">
          YouTube chooses the quality by itself. To choose it yourself, point at the video, press
          the gear in its top right corner and then Quality. 1440p and 4K need a fast connection,
          and this device can run a few seconds behind the others while the video loads.
        </p>
      </section>
      <section class="setting-card" aria-label="Device synchronization">
        <h3>Device synchronization</h3>
        <p>Local to this device. The shared music and queue stay unchanged.</p>
        <label>
          Synchronization mode<select
            aria-label="Synchronization mode"
            value={syncMode}
            onchange={(event) => browserStorage.set(SYNC_MODE_KEY, event.currentTarget.value)}
          >
            <option value="stable">Stable connection</option><option value="precise">
              Precise alignment
            </option>
          </select>
        </label>
        <p>
          Stable favors uninterrupted video with fewer small jumps. Precise follows the shared clock
          more closely and may adjust the video more often.
        </p>
        {#if room.mode === 'discord'}<div class="calibration">
            <label for="local-sync-offset">
              Video timing adjustment <output>
                {syncOffset > 0 ? '+' : ''}{syncOffset.toFixed(1)} s
              </output>
            </label>
            <input
              id="local-sync-offset"
              aria-label="Video timing adjustment"
              type="range"
              min={-MAX_SYNC_OFFSET_SECONDS}
              max={MAX_SYNC_OFFSET_SECONDS}
              step="0.1"
              value={syncOffset}
              oninput={(event) => adjustOffset(event.currentTarget.value)}
            />
            <button class="button secondary" onclick={() => adjustOffset('0')}>
              Reset video timing
            </button>
            <p>If video runs ahead of Discord audio, move left.</p>
          </div>{/if}
        <div class="sync-actions">
          <button class="button secondary" disabled={!ready} onclick={() => sync(true)}>
            Sync now
          </button>
          <button
            class="button secondary"
            disabled={!enabled || loading}
            onclick={() => void reload()}
          >
            Reload video
          </button>
        </div>
      </section>
    </div>
    {@render settings?.()}
    <details
      class="playback-diagnostics"
      ontoggle={(event) => {
        diagnostics = event.currentTarget.open ? playerDiagnostics() : null;
      }}
    >
      <summary>Playback diagnostics</summary>
      <p>Anonymous counters on this device. No song, room or account details are recorded.</p>
      <button class="button secondary" onclick={() => (diagnostics = playerDiagnostics())}>
        Refresh diagnostics
      </button>
      {#if diagnostics}<pre>{JSON.stringify(diagnostics, null, 2)}</pre>{/if}
    </details>
  </div>
</details>

<style>
  .player-area {
    position: relative;
  }
  .audio-prompt {
    overflow: hidden;
  }
  .audio-prompt > :global(*) {
    position: relative;
  }
  .audio-prompt > .backdrop {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    /* Dark enough for the text above it, whatever the cover looks like. */
    filter: blur(28px) brightness(0.28);
    transform: scale(1.15);
  }
  .audio-prompt > .cover {
    width: min(44%, 560px);
    aspect-ratio: 16 / 9;
    object-fit: cover;
    border: 1px solid #ffffff1f;
    border-radius: var(--radius);
    box-shadow: 0 12px 40px #0009;
  }
  .player-status {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 9px;
    margin-top: 14px;
    color: var(--muted);
    font-size: 13px;
  }
  .control-scope {
    margin-left: auto;
    color: var(--muted);
    font-size: 0.9em;
  }
  .local-sync {
    margin-top: 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius, 12px);
    padding: 16px 20px;
    background: var(--surface, #14161a);
    color: var(--muted);
    font-size: 13px;
    line-height: 1.6;
  }
  .local-sync > summary {
    cursor: pointer;
    color: var(--text);
    font-size: 14px;
    font-weight: 650;
    padding-block: 4px;
  }
  .settings-content {
    display: grid;
    gap: 22px;
    padding-top: 20px;
  }
  .device-settings {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
    gap: 16px;
  }
  .setting-card {
    min-width: 0;
    padding: 20px;
    background: #15161c;
    border: 1px solid var(--line);
    border-radius: 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .setting-card h3 {
    margin: 0;
    font-size: 15px;
    color: var(--text);
  }
  .setting-card p {
    margin: 0;
    line-height: 1.65;
  }
  .setting-card .setting-hint {
    font-size: 12px;
    color: #a6a8b7;
  }
  .setting-card > label {
    display: grid;
    gap: 8px;
    font-weight: 600;
    color: var(--text);
  }
  .local-sync select {
    width: 100%;
    min-height: 46px;
    padding: 10px 36px 10px 12px;
    border: 1px solid #4d5061;
    border-radius: 9px;
    background: #0e1016;
    color: var(--text);
    font: inherit;
  }
  .sync-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: auto;
  }
  .sync-actions .button {
    flex: 1 1 auto;
  }
  .calibration {
    display: grid;
    gap: 12px;
  }
  .calibration label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    color: var(--text);
  }
  .calibration input {
    width: 100%;
    accent-color: var(--red);
  }
  .calibration output {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .playback-diagnostics {
    border-top: 1px solid var(--line);
    padding-top: 16px;
  }
  .playback-diagnostics summary {
    cursor: pointer;
    font-weight: 600;
  }
  .playback-diagnostics p {
    margin-block: 12px;
  }
  .playback-diagnostics pre {
    max-width: 100%;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    padding: 14px;
    border-radius: 10px;
    background: #0c0d11;
    font-size: 12px;
  }
  @media (max-width: 600px) {
    .control-scope {
      width: 100%;
      margin-left: 0;
    }
    .setting-card {
      padding: 16px;
    }
  }
  .player-mount,
  .player-mount > div {
    width: 100%;
    height: 100%;
  }
  .exit-fullscreen {
    position: absolute;
    top: calc(8px + env(safe-area-inset-top));
    right: max(16px, env(safe-area-inset-right));
    z-index: 2;
  }
  .audio-stage:not(.exit-row) > .exit-fullscreen {
    opacity: 0;
    pointer-events: none;
  }
  .audio-stage:fullscreen,
  .audio-stage.fullscreen {
    width: 100vw;
    height: 100vh;
    border: 0;
    border-radius: 0;
    background: #000;
  }
  .audio-stage.fullscreen-fallback {
    position: fixed;
    inset: 0;
    z-index: 1000;
  }
</style>
