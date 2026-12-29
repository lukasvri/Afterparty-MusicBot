# How Afterparty fits together

[Documentation](README.md) · [Installation](INSTALLATION.md) · [Configuration](CONFIGURATION.md) · [State machine map](STATE_MACHINES.md)

Afterparty has a self-hosted Core service and a website. The services share state through an authenticated HTTPS connection; they do not share a database file.

```mermaid
flowchart TB
    subgraph Browser[Browser]
        UI[Afterparty interface]
        Video[Official YouTube embed]
        Local[Device-local evenings and preferences]
        UI --> Video
        UI --> Local
    end
    subgraph Website[Native Worker / D1]
        Routes[Pages and API routes]
        D1[(Room data and bridge jobs)]
        Routes --> D1
    end
    subgraph Host[Your Core host]
        Core[Discord and room services]
        Audio[FFmpeg decode / mix / Opus]
        Guilds[(SQLite per Discord server)]
        Core --> Audio
        Core --> Guilds
    end
    UI <-->|HTTPS| Routes
    Routes <-->|Authenticated HTTPS| Core
    UI <-->|Ticketed live transport| Core
    Audio --> Voice[Discord voice channels]
```

## Source map

The native SvelteKit website in `apps/web` is the only interface. Shared API handlers live in `lib/api/` and retain their existing public URLs, data and authorization contracts. Classic, its service-binding fallback and its React build have been removed at the owner’s request.

| Responsibility | Canonical location | Entry point |
| --- | --- | --- |
| Website routes and page composition | `apps/web/src/routes/` | `+page.svelte`, `discord/+page.svelte`, `games/+page.svelte` |
| v3 feature implementations | `apps/web/src/lib/` | Feature folders below |
| Shared website API handlers | `lib/api/` | `route.ts` adapters into `lib/` |
| Website room persistence and catalog | `lib/` | `server.ts`, `concert-catalog.ts` |
| Website visitor counts, heartbeat and directory SQL | `lib/room-visitors.ts` | `server.ts` owns access; `db/schema.ts` and `drizzle/` own the index; `scripts/measure-room-visitors.ts` measures isolated read/write/space cost |
| Public room discovery UI | `apps/web/src/lib/rooms/RoomDirectory.svelte` | Local name/code filtering and counts, single-flight visible-page refresh, retained last-good results on failure and abort on unmount; `apps/web/tests/directory.browser.ts` covers recovery and navigation |
| Shared persistent music workspace | `apps/web/src/lib/ui/MusicWorkspace.svelte` | Room and public concert routes supply queue, search and library snippets; owns tab visibility, inactive-panel isolation, focus and first-open library mounting |
| Browser-room view | `apps/web/src/lib/rooms/RoomView.svelte` | The open room as its members see it: player, workspace, invitation, phone tabs and TV layout, with `RoomSettings.svelte` and `RoomSearch.svelte`; the root route keeps the welcome page, joining, leaving and the address |
| Festival sets page | `apps/web/src/lib/library/SetsBrowser.svelte` | A view of `/`, so a room plays on beneath it. `set-index.ts` reads the generated `lib/set-index.json`, `set-search.ts` finds sets for it and for the library, and `set-address.ts` keeps every choice in the address. `/sets` is the address to share. Back returns to the set or artist that was pressed, which the component remembers until the page is loaded again. |
| Screen that stays on | `apps/web/src/lib/ui/screen-awake.ts` | One helper for a round of a music game, the game lobby (5 minutes) and TV mode while the room is empty or paused (20 minutes). A playing video needs none, and a remote never asks. |
| Short address for a TV | `apps/web/src/routes/tv/+page.svelte` | One field for a room code, which opens `/?room=CODE&tv=1`. |
| Install on a phone or computer | `public/manifest.webmanifest` | Name, colours and PNG icons drawn from `public/favicon.svg`. There is no service worker, so nothing is stored for offline use and an update is never held back. |
| Address and Back button | `apps/web/src/lib/ui/address.ts` | Open rooms, Sets, TV mode and entering a room add one history entry each; closing by hand steps back only over an entry added here, and an invitation's private key is dropped before any entry is written; `apps/web/tests/room-history.browser.ts` |
| Rooms opened recently | `apps/web/src/lib/rooms/recent-rooms.ts` | Five at most, in this browser only, shown by `RecentRooms.svelte`; gone when removed, ended or answered with 404 |
| Browser-room queue UI | `apps/web/src/lib/rooms/RoomQueue.svelte` | Host action disclosures, guest votes and Escape/action focus recovery; scoped commands and queue revisions remain in `room-client.ts` |
| Website auth and scoped Core proxy | `lib/` | `discord-auth.ts`, `admin-session.ts`, `core-server.ts` |
| Browser security policy and response headers | `apps/web/` | `vite.config.ts`, `src/hooks.server.ts`, `src/lib/server/security-headers.ts` |
| Browser-room transport and recovery | `apps/web/src/lib/rooms/room-client.ts` | Serial revisioned controls with exact native receipt revisions; opaque IDs correlate current-room/epoch/source SSE commits to pending native transport, with HTTP fallback and a 32-command private deduplication history shared by Core/Worker in `room-state.ts` and receipt validation in `protocol.ts`; newer SSE timelines win over older receipts; one explicit-conflict retry only for unchanged playback; temporary authenticated-read loss can retain a fresh calibrated public stream while commands stay disabled. Explicit reconnect replaces the stream and retires its callbacks while rereading authenticated authority. Access errors and expired leases stop playback |
| Native YouTube user intent | `apps/web/src/lib/rooms/player-intent.ts` | Current iframe focus/activation, programmatic echo suppression, bounded local-pause confirmation, queued-seek progress and fresh-timeline confirmation; `RoomAudio.svelte` owns player lifecycle, optional automatic local startup for browser music rooms, coalesced native intents and permission callbacks, and does not issue transport commands during an unconfirmed device pause |
| Shared room position and future start | `services/core/src/room-state.ts` | `roomPlaybackPosition` and `changeRoom`, reused by Core and Worker; the first accepted addition/approval starts an empty room; later additions retain playback/pause intent. Playing seeks re-anchor immediately. New or never-started videos get a 1.5 s shared start barrier; resuming a started video gets a 0.75 s barrier |
| Shared browser storage and playback rules | `lib/` | `browser-storage.ts`, `live-room.ts`, `playback-sync.ts` (canonical precise default, explicit stable preference, backoff for a repeated fixed lag, drift thresholds and sustained-correction evidence), `player-lead.ts` (how early this device must give a command to be heard in time, and the short trim after a start; `RoomAudio.svelte` resets evidence with its player lifecycle) |
| Optional browser error privacy and initialization | `lib/error-reporting.ts` | Native root layout; [policy](OBSERVABILITY.md) |
| Shared bot settings, bounds and UI fields | `services/core/src/settings.ts` | Imported by Core and the native website |
| Concert links and legacy room resolution | `services/core/src/concert-links.ts`, `apps/web/src/lib/server/legacy-concert.ts` | Explicit guild URLs and bounded, exact-room compatibility redirects |
| Shared bridge checkpoint wire contract | `services/core/src/bridge-checkpoint.ts` | Core publisher and Worker presence negotiation, intent validation and bounded authority reads; no runtime services or credentials |
| Shared social messages and validation | `services/core/src/social-protocol.ts` | Browser-safe; no database, token signing or Node imports |
| Device-local reaction expiry | `lib/social-reactions.ts` | Used by the reaction sky and the native social client |
| Discord/Core startup | `services/core/src/` | `main.ts`, `guilds.ts`, `server.ts` |
| Playback and source extraction | `services/core/src/` | `engine.ts`, `audio.ts`, `providers.ts`, `extractor.ts` |
| Even loudness and rare-event counts | `services/core/src/` | `song-loudness.ts` measures how loud a song is and gives it one fixed gain; `counters.ts` counts rare events for the administrator, by fixed names and in memory only |
| User search relevance | `services/core/src/music-search.ts` | One bounded title/artist and recording-format ranking policy, with canonical positive/empty cache bounds shared by Core search and Worker fallback; Core radio retains fresh empty-result retries and its separate admission/ranking pipeline |
| YouTube search | `services/core/src/youtube-search.ts` | Finds videos on the public result page, remembers them for five minutes and shares one small request allowance across the process, with searches ahead of radio and radio ahead of suggestions, because playback uses the same address. A refusal pauses it for 30 minutes, doubling up to four hours. `providers.ts` verifies details and falls back to the Data API, then the extractor unless YouTube has refused. Playlist matching never uses the page. `youtube-page.ts` is the bounded page reader shared with the disclosure check |
| Festival sets in `/play` and concert radio | `services/core/src/festival-sets.ts` | Suggests full sets without a search, and gives `concert-radio.ts` the next set after one. `set-words.ts` decides which words tell sets apart and corrects typing mistakes, for the bot and the website's library alike. The website corrects every search that finds nothing; `/play` does so only for a festival, a request for a set or a longer artist name, because most of its searches are songs. `festival-sets.json` is a compact copy of `lib/concert-catalog.ts`, because the bot's image contains only `services/core`; run `npm run festival:sync` after changing the catalog |
| Continue a long set | `services/core/src/places.ts` | Remembers where recordings over 20 minutes were left, and reads the start time in a YouTube link |
| Other music sources | `services/core/src/` | `audius.ts` (search, links and audio), `apple-music.ts` (links and an artist's top songs), `spotify.ts` (names from links) |
| Connect Spotify | `apps/web/src/lib/library/` | `spotify-connect.ts` signs in, reads and writes from the browser only; `spotify-session.svelte.ts` is the one sign-in that the library, `SpotifySave.svelte` and the player's `SpotifyLike.svelte` share; `spotify-match.ts` finds a video's song on Spotify with Core's `matching.ts` |
| Related artists and songs for radio | `services/core/src/open-catalog.ts` | ListenBrainz and MusicBrainz, ranked by genre and shared listeners; `recommendations.ts` caches the answers and falls back to Deezer |
| Shared provider work | `services/core/src/provider-work.ts` | Core and Worker search/metadata deadlines and independent subscriber cancellation; existing providers retain batching, cache and fallback ownership |
| Shared room-radio queue selection and existence checks | `services/core/src/room-radio.ts` | One lazy selection policy for Core and website fallback; `room-state.ts` owns command/prefetch eligibility |
| YouTube radio disclosure verification | `services/core/src/youtube-content.ts` | Bounded public watch-page identity/disclosure checks and shared cache; `radio-pipeline.ts` verifies winners and preferred video uploads; private versioned queue markers prevent unchecked pending suggestions from starting |
| Shared browser-room seek bounds | `services/core/src/protocol.ts` | `roomSeekPosition` clamps Core/Worker seeks and native browser command targets; `lib/playback-sync.ts` converts device calibration before submission and confirmation |
| Shared browser-room queue capacity | `services/core/src/protocol.ts` | `ROOM_QUEUE_LIMIT` and `roomQueueCapacity` reserve pending requests; Core and native room/library controls use the same bounds |
| Discord player and commands | `services/core/src/` | `discord.ts` owns interactions and voice; `player-message.ts` the card, its buttons and how often it is edited; `player-forms.ts` the forms its buttons open; `commands.ts` adding and controlling music; `music-links.ts` reads links and song names out of a message or a list; `voice-status.ts` the song under the voice channel's name |
| Guess the Song in a voice channel | `services/core/src/` | `voice-quiz.ts` owns the rules, rounds and song choice; `discord-quiz.ts` owns `/guess`, the card, its buttons and the sound; `quiz-http.ts` and `quiz-view.ts` own what the website may see and do; `voice-quiz-songs.json` is the collection. `engine.ts` lends the voice channel and takes it back (`lend`, `takeBack`); the engine never learns the song. See [Guess the Song in Discord](GUESS_IN_DISCORD.md) |
| Core rooms, games and social authority | `services/core/src/` | `rooms.ts` (also decides when radio waits for people), `guess-game.ts`, `social.ts`; `guess-year.ts` finds the videos for [Guess the Year](GUESS_THE_YEAR.md) |
| Website schema and migrations | `db/`, `drizzle/` | Existing D1 migration sequence |
| Core schema and data | `services/core/src/` | `store.ts` (`trySave` and `cache` are only for saves that nobody waits for, which a full disk may not turn into a stop; commands that cannot be saved then run from memory), `migrate.ts`; private data stays outside Git |
| Local checks, builds and browser fixtures | `scripts/`, `apps/web/scripts/`, `apps/web/tests/`, `services/core/tests/` | `npm run check:all` plus browser suites; `apps/web/scripts/browser-ci.ts` owns conservative PR selection from the canonical browser command |
| Host update and recovery | `operations/`, `services/core/` | [Operations](../services/core/PUBLIC_RELEASE.md) |

The v3 feature folders keep each component beside its client and behavior helpers:

| Folder in `apps/web/src/lib/` | Contents |
| --- | --- |
| `rooms/` | Filtered room discovery and refresh recovery, lifecycle, queue disclosures and total time, song progress, public QR/TV sharing, synchronized player, local fullscreen and diagnostics |
| `concert/` | Public Discord concert client, scoped search/additions, protected seek, session history and shared-clock audio adapter |
| `games/` | Guess the Song: the game with Discord voice (`VoiceGame.svelte`), and the room game's client, presets, ranking, audio and YouTube player (`YearVideo.svelte`) |
| `library/` | Favorites/evenings, playlist import and festival catalog |
| `social/` | `ReactionBar.svelte` with `reaction-sender.ts` (the buttons), `ReactionSky.svelte` (everybody's reactions from the live stream, behind the video, and over it only in theater mode and full screen) and shared moments (`RoomSocial.svelte`, `room-social-client.ts`) |
| `admin/` | Server-scoped administration client, DJ desk and pure cue/transition rules |
| `server/` | Native API dispatch and host-transition guard |
| `ui/` | Root-rendered global theme, shared `AppHeader.svelte`/`AppNavigation.svelte`, `PageToolbar.svelte`, `AppFooter.svelte`, device-local `TheaterToggle.svelte` (tab-sized video, exit/focus/scroll lifecycle), `VideoIdle.svelte` (our buttons on the video leave with a still mouse), `TvModeActions.svelte` (full screen for rooms and concerts), persistent music workspace with the same four tabs everywhere, `SettingGroup.svelte`/`SettingToggle.svelte` for settings, `Ambience.svelte` with `video-stills.ts` (the page light, from the stills YouTube publishes of a video), shared icons, public-page frame, saved motion preference, decorative concert scenery, shared search thumbnails and copyright form |

Shared surfaces, focus styles and the TV layout of rooms and concerts live in `apps/web/src/lib/ui/AppTheme.svelte`, with the list of next songs in `rooms/TvUpNext.svelte`. TV browsers stay on the Chromium they were sold with, so `vite.config.ts` writes CSS that Chromium 94 can read; `AppHeader.svelte`, `PageToolbar.svelte` and `AppFooter.svelte` own the common five-section frame; routes supply contextual actions and retain feature layout and authority. Validate 4K, QHD and 1080p plus mobile, including readable invitations and retained player controls.

Routes compose these features and import individual modules. `MusicWorkspace.svelte` keeps queue and search mounted when switching tabs, mounts the library on its first visit and retains it afterward. Its fourth tab, **Room** or **Concert**, holds the settings on every screen. On a phone `RoomView.svelte` keeps the video on top by style alone. Inactive panels are hidden and inert; selection restores focus without recreating the player or issuing playback commands. Routes retain room/session and command authority. The optional library stays behind its dynamic import. Decorative concert scenery loads only for the welcome and empty-room views; active rooms do not download its SVG component. `ConcertScenery.svelte` owns SVG equipment geometry, lighting and visibility-based animation pausing. Its optional action snippet sits outside the decorative SVG on the booth front; the root route retains the search action and its loading/failure fallback; `TrackThumbnail.svelte` owns shared search-image loading and failure presentation, and `QueueTrack.svelte` owns the number, cover, duration and text of a queued song in rooms, concerts and DJ tools. Avoid an all-features barrel that would eagerly load unrelated code. Tests import the same canonical modules from the feature folders.

The room client owns sequential library additions, capacity preflight and session
retirement. Library tools exclude current, queued and pending tracks before an
explicit addition. Playlist metadata polling alone may retry transient failures;
starts and queue mutations are never automatically replayed. Concert additions
retain their separate fresh-revision and private-receipt lifecycle. The website's
50-track selection budget does not change the bot's configured playlist limit.

Shared contracts belong in browser-safe modules; authorization and persistence remain in their server implementations. Reuse the existing contracts and pure rules across Core and the website. The 26 API route adapters in `lib/api/` preserve URLs and authorization without a second frontend.

## Discord playback

`services/core/src/main.ts` connects the Discord bot, creates the guild registry, starts the HTTP services and runs the website bridge. Each guild has an engine, commands and store. The initial owner server uses `/data/core.sqlite`; additional servers use `/data/guilds/<server-id>/core.sqlite`.

Providers resolve playable sources and metadata. FFmpeg decodes, mixes and encodes audio for Discord. The engine owns the playback timeline, queue revisions, recovery and radio decisions. A shared extraction gate bounds concurrent media processes and prioritizes audio startup. The mixer owns one effective fade calculation for readiness and the actual transition, with a bounded background reservoir and explicit read ownership across source promotion. Configured overlap is honored when the remaining tail can cover it. The end of the music counts, not the end of the file, and silence before the next song is left out too, except in public concerts.

With "Play all songs equally loud" on, every song has one fixed gain toward -14 LUFS, between -14 and +4 dB, with room for its peaks. FFmpeg measures six windows of 15 seconds in the background, from the address the player already has, one scan at a time for all servers and at low priority. The result is kept per song, up to 1000 per server. The next song is usually measured before it starts. A song that is heard first begins at the usual gain and glides once, by at most 1.5 dB per second. After a failed scan it stays at the usual gain, and three failures in a row stop all scans for ten minutes. New songs then play at the usual gain too. Guess the Song is not adjusted.

[Radio 2.0](RADIO.md) uses one platform-neutral selection pipeline for Discord providers, browser rooms and the website fallback. Optional catalog and bounded search adapters supply candidates; shared policy checks content, recording identity, style, exclusions and playback capabilities before ranking them. The engine and room handlers retain final generation/revision checks and own all playback and persistence changes.

Ordinary `/play` tracks are private Discord music. `/concert` exposes concert state to the website; the compatibility handler also accepts cached `/konsert` invocations. Public concert operations do not gain access to a guild's private tracks, requester information or administration.

## Browser rooms

The website stores browser room data in D1. Core's room service supplies live room updates and progression; the website includes fallback room handling when that transport is unavailable. Browser rooms have their own queues, revisions, host tokens and permissions. They do not share Discord guild history.

Each browser plays video through the official YouTube embed and applies the shared timeline. Buffering, autoplay and network delay still differ between devices. Local volume, synchronization preferences, diagnostics and saved evenings stay on the device. See [own rooms](OWN_ROOMS.md) for the exact behavior and recovery boundaries.

## Commands and live state

Browser APIs and clients live in `lib/api/`, `lib/` and `apps/web/src/lib/`. The website authorizes commands before forwarding them to Core. Direct live transport uses short-lived tickets. A continuous HTTP stream (`/events` in Core) carries live state; polling and queued bridge jobs provide fallback paths.

Queue revisions reject stale edits. Clock sampling accounts for transport delay, while each client compensates for its own buffering. The website displays playback state; it does not independently advance Discord audio.

Each Opus packet builds on the ones before it, and Discord hears five silent packets at every break. `OpusStream` in `audio.ts` therefore starts a new encoder after a pause or reconnect. That encoder hears silence first, then everything that was not sent yet, and the first 10 ms fade in. Without this the listener's decoder and the encoder disagree, and music resumes about 17 dB too quiet. The encoder also expects 2% packet loss at every bitrate, so that a packet lost on the way is heard for a shorter time. That costs up to 2% more data and hardly any quality.

## Access and secrets

Core and the website use a shared bridge secret. Discord OAuth supplies administrative identity and server permissions. Ownership, Administrator or Manage Server permission is checked for the selected guild; legacy owner access does not grant another guild's administration.

Bot tokens, OAuth client secrets, environment files and deployment-specific hosting settings stay private on the host or hosting platform. The repository contains templates only. See [configuration](CONFIGURATION.md) and [security](../SECURITY.md).

## Build and operations

The website uses SvelteKit, Svelte 5, Vite and a standalone Cloudflare Worker/D1 backend. Core uses Node.js, Discord libraries, SQLite, FFmpeg and yt-dlp. Compose runs Core separately from the website. A website deployment does not keep an offline Core host available.

`npm run check:all` validates isolated application and recovery behavior and builds the website. Production listening, source availability, reconnect behavior and simultaneous real voice capacity require host validation. [Host readiness](HOST_READINESS.md) and [operations](../services/core/PUBLIC_RELEASE.md) cover backups and reviewed updates.
