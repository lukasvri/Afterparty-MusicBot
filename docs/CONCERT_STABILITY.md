# Concert queue and audio stability review

Source version: 2.1.0. This review does not establish deployment or production sound quality.

## Concert queue permissions

Discord concerts and browser rooms share the queue presentation and settings components.
Discord queue state comes from Core, including pending website requests, votes and approval
settings. Moderation, reorder, removal, clear and undo require a validated Discord grant
for the selected guild. The existing owner session is restricted to the configured default
guild. A client-supplied host flag never grants access. Core authenticates the website bridge
and rechecks the selected guild's grant for privileged operations.

Concert edits address entry IDs, carry a queue revision and preserve private Discord tracks.
Undo preserves private track ordering and expires when playback changes. Queue edits during
an active crossfade are rejected until the transition ends. Votes do not invalidate prepared
audio. Approval applies to public website additions; existing Discord command permissions
continue to govern music added from Discord. Guests see voting and pending requests, while
management controls require the server's administration permission.

The website and Core must be updated together through the documented local rollout. An older
Core has no concert-queue endpoint. If the endpoint is unavailable, the website reports that
condition instead of pretending that local settings control Discord.

## Audio boundaries

- Crossfade PCM is prepared separately, with a maximum of 600 stereo frames, about 2.3 MiB
  per mixer. The fade starts only after its buffer is ready. A slow or failed next source
  cannot block available main-track frames. If it is not ready, playback continues without
  the scheduled fade. At the real end of the main source, the normal next-track path applies.
- Silence between songs is left out of a transition in ordinary Discord music, with or without
  crossfade: at most 15 seconds at the end of a song and 10 at the start of the next, below
  -50 dB. It is found in the audio that is already decoded, so it needs no analysis and no
  request. An opening that is silent for longer is left alone. A song that is added while only
  the silent end is left takes over at its first sound, once that is found. Public concerts are
  never cut, because the website shows the whole video. A change of song that still has more than
  one second below -45 dB is counted as `quiet-transition` in the diagnostics.
- The loudness scan of a song is a process of its own with low priority, one at a time for all
  servers. It holds only numbers, never audio, and it ends when the song is skipped, stopped or
  closed. Playback never waits for it. The gain is constant within a song, apart from one slow
  glide when a song starts before it is measured. A song whose scan fails, or that starts while
  scans are paused, stays at the usual gain of measured songs, so a refusal is never heard as a
  jump. When the disk cannot be written, results stay in memory until a restart. Public concerts
  get a gain too, but no cut.
- The decoder's six-second data deadline precedes the sink's seven-second missed-frame limit.
  An unfinished sink source is an interruption, not a natural end. Recovery retries the same
  entry at the consumed position at most twice, then advances. Explicit stop and pause remain
  separate. Live-source recovery starts at the live edge. Two minutes of healthy playback
  start a new set of attempts.
- Before Core gives up on a song, it checks whether the host can reach YouTube at all. During
  an outage it holds the song at its position and checks every five seconds for up to ten
  minutes, so the queue stays. Commands and other servers do not wait for it. A song that was
  already playing gets three more tries, five seconds apart, once the network works. A new
  song that fails while the network works is dropped at once.
- A voice connection has 20 seconds to recover. After that, Core keeps the song and its
  position, and tries for about five minutes to rejoin the channel it was last in, while a
  listener is there. `/stop`, `/disconnect`, removing the bot or an empty channel ends this.
  `/play` or a Core restart also continues the held song. If the first join after a restart
  fails, the song waits for `/play`.
- With "Leave when no listeners remain" on, an empty voice channel pauses the music for one
  minute. A returning listener continues it, unless somebody had paused it before. After the
  minute Core leaves. With requested songs waiting, the interrupted song goes back to the front
  of the queue at its position. Otherwise it can only be brought back from the player, so it
  does not delay the next `/play`.
  The automatic pause is never saved, so a Core restart or a later return plays on. A pause
  somebody chooses during the minute counts as usual. Before leaving, Core checks the channel
  and the setting again. A group that changed channel can use `/play` there at once, and the
  bot follows. `/stop` and `/disconnect` work from the new channel too.
- An explicit stop clears the queue, but the player offers the stopped songs back, at the same
  position, until something else is queued. This is in memory only and ends with a Core restart.
- A Core restart brings an interrupted song back at the volume and repeat mode it had. After
  `/stop`, the next start uses the default volume without repeat.
- The sleep timer is a saved moment. It holds through an outage or a Core restart, and a moment
  that passed while Core was down stops the saved music. Stopping, disconnecting or leaving an
  empty or finished channel ends it, so it never cuts off a later session.
- Core keeps up to 20 seconds of decoded music in front of the mixer to outlast a network
  interruption, and only about a third of a second after it. A new volume and ducking therefore reach
  listeners in under a second, gliding instead of jumping. After an interruption long enough to
  be heard, Core gathers one second before it plays on, so an uneven line gives one short pause
  rather than a row of gaps.
- Buffering freezes the reported authoritative audio position without reporting an explicit
  pause. The browser retains its player during the stall, then uses normal sustained-drift
  correction after recovery. Explicit pause remains immediate.

Admin diagnostics expose missing frames, longest interruption, maximum event-loop delay and
up to 50 recent fixed-code audio events. FFmpeg stderr is reduced to fixed categories, never
stored or displayed verbatim. Voice reconnects include elapsed time. Rare events are also counted
by fixed names for all servers together. Diagnostics are in memory and reset on restart. When the
disk does not take Core's automatic saves (position, queue and history), the music goes on, new
songs can still be found, and commands from the website are kept in memory. The queue and the
position are tried again every second, and administration says so until saving works again; the log and `save-failed` in the events repeat it
at most once a minute. `/health` includes aggregate audio buffering/interruption information.
Browser-local `window.afterpartyPlaybackDiagnostics()` returns bounded anonymous buffer and
correction events; it does not upload them.

## Evidence and limits

Automated tests cover queue moderation, stale revisions, private music preservation, cross-guild
authorization denial, false host claims, and both administrator and guest browser controls.
Synthetic audio cases cover a stalled/ended/failing next decoder, unfinished sink idle, bounded
same-track recovery and buffering versus explicit pause. Real FFmpeg fixtures check stereo Opus
encoding and a prepared crossfade at 96 and 192 kbit/s.

The quality regression simulates a 1440p to 720p event with brief buffering. It asserts the same
player instance, unchanged video-load count, no seek correction, and no shared transport command.
This is not proof of actual YouTube adaptive-quality behavior. Access to YouTube's iframe API
from this cloud environment returned HTTP 403, so the reported return to 1440p remains
unreproduced. No obsolete quality-setting API or artificial quality lock is used.

The historical production observations supplied on 15 October are context, not fresh measurements.
No production bot, live Discord account, private production data or active concert was used for
this review. There has been no production restart, deployment, multi-guild load test or end-to-end
listening test. Follow the local backup and active-playback safeguards in the operations guide.
