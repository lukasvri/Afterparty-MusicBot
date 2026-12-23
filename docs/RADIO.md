# Radio: themed discovery, selection and the original song

[Documentation](README.md) · [Own rooms](OWN_ROOMS.md) · [Music sources](../services/core/docs/music-sources.md)

Radio follows the most recent explicit song choice that becomes current. An automatically recommended song does not replace that original. This prevents a chain of individually related recommendations from gradually changing the station's direction.

## Radio 2.0 selection architecture

Discord providers and browser-room selection now use one platform-neutral TypeScript pipeline. The website's D1 fallback imports the same room adapter. Transport, persistence, playback clocks, queue revisions and generation checks remain outside the selector.

```mermaid
flowchart LR
    Original[Original manual song and private exclusions] --> Metadata[Validate or refine recording metadata]
    Metadata --> Discovery[Bounded catalog and search adapters]
    Discovery --> Admission[Content, style, recording and capability checks]
    Admission --> Ranking[Compare eligible pools and artist diversity]
    Ranking --> Result[One candidate and sanitized diagnostics]
    Result --> Owner[Existing engine or room revision checks]
```

The selector treats the supplied lookup context as read-only and builds a fresh selection context for each call. It filters known seed/history/rejected catalog recordings before spending playback-matching slots, gathers bounded candidate pools and ranks eligible choices together. Artist diversity takes precedence over a favorite among otherwise suitable choices; favorites still break comparable choices. A provider's first match does not automatically win. Candidate relationship evidence is checked per candidate and tied to the original seed, never granted to an entire search pool because one catalog track was related.

The recommendation ranking spreads the existing catalog hydration budget across
artists before retrying another song by an attempted artist. This prevents three
unavailable recordings from one artist from hiding a later usable candidate.
Final ranking first retains genre/relationship quality, then considers artist
frequency in the last five tracks and a short preference against the immediately
previous artists. A known matching specific genre or named station recording ranks
ahead of a catalog-related recording whose style is unknown, unless that artist was
heard in the last two songs. Collaborations count for their lead artist. From the second
song by an artist that listeners skipped within 24 hours, that artist sorts after the
others and a matching genre label no longer helps them.
All of these are preferences: the only eligible result can still play. Comparable candidates may
prefer a stored favorite and an official upload, with stable provider order as
the final tie-breaker. No audio analysis or cross-server listening profile is
introduced.

Among artists equally eligible under that short cooldown, exposure in the last
20 tracks breaks ties before favorites and provider order. Otherwise a fixed
provider pool can repeatedly cycle its first six artists while later artists
never get a turn. A deterministic 24-round fixture with eight eligible artists
previously selected six; the updated policy selects all eight, including each
in the first rotation, without another discovery request. This balances existing
candidates; it does not replenish an exhausted provider pool or enlarge a finite
station catalog.

## User search relevance

Manual search ranks the existing provider pool locally through
`services/core/src/music-search.ts`, shared by Core and the Worker fallback.
Complete title/artist matches and exact recording titles take precedence over
provider position. Accents and punctuation normalize for comparison, while the
original provider query, quoted terms and negative exclusions remain unchanged.
Unrequested remixes, covers and spoken formats receive a lower preference among
similarly relevant results; explicit version and festival/live-set requests keep
their intent. A song named “Live Forever” is not automatically a request for a
live performance. Unavailable embeds and declared AI are preferences rather than
a ban on explicit manual choices.

Ranking inspects at most 50 existing results, removes duplicate video IDs only
and preserves provider order for ties. It makes no provider or metadata calls
and does not merge distinct uploads by guessed recording identity. Music-only
radio discovery bypasses this ordering and retains its stricter admission,
recording and style rules. This policy improves observable result ordering;
live-provider relevance and individual musical taste still require acceptance.

Live-performance intent requires a trailing `live` qualifier or an explicit
venue/version context. A studio remaster of a song named “Live Forever” therefore
keeps its normal preference over a concert recording; adding `live` still requests
that performance. No provider query or extra lookup is introduced.

Core and the Worker share the manual search cache bounds: one hour for nonempty
results and one minute for successful empty results. Core radio's `musicOnly`
search deliberately does not retain successful empties, so an explicit radio
retry can recover immediately. Errors remain retryable rather than being cached
as successful empty searches. Search count/mode keys and per-caller copies remain
isolated. See the [source-backed next-step review](SYNC_RADIO_SEARCH_REVIEW.md).

### NCS stations without a provider key

An untagged `Janji - Heroes Tonight` or Lost Sky recording previously fell back
to an artist search. That could repeat one artist and admit unrelated uploads
whose title looked like `Artist - Song`. The shared selector now recognizes two
small, explicit recording groups in `services/core/src/radio-stations.ts`:
melodic NCS EDM and melodic NCS trap. These are editorial relationships between
named songs, rather than inferred genre labels or a whitelist of the NCS channel.

The selector searches for unheard named recordings across artists, using the
same diversity preference as catalog matching. Actual artist, title, version and
feature credits must match. Conflicting explicit styles, AI declarations,
non-music, live uploads, cover versions, excluded IDs and recent recordings still
fail. An arbitrary upload from Janji, Lost Sky or NoCopyrightSounds does not gain
station membership. The original manual song remains the anchor after advancing
or restoring a room. The finite groups cannot guarantee unlimited discovery.

At most three targeted station searches run, inspecting at most twelve results
each. These share the existing four-attempt budget with catalog hydration;
`curatedSearches` reports their count separately from the two generic discovery
searches. They work in Core, browser rooms and the website fallback without
Last.fm credentials. Generic artist searches are omitted for a recognized station
when they cannot provide useful theme evidence.

### Declared AI content

Automatic radio rejects explicit AI-generation, AI-cover, synthetic-vocal and
Suno/Udio declarations from titles, artist/uploader names, descriptions and tags.
The YouTube synthetic-media flag also counts as negative evidence. The bounded
classifier is shared with provider ingestion and local search suggestions.
Explicit production, composition, assistance and recreation declarations also
count, including Norwegian KI wording. Re-created upload labels and Norwegian
vlogg titles cannot enter automatic radio. Ordinary song titles such as “Recreate
Me” remain eligible when they contain no reconstruction label or negative metadata.
Negative evidence survives metadata caching, public recording copies and room
persistence, so a clean title cannot erase a declaration in the description.
Versioned caches require fresh metadata instead of reusing the older format.

YouTube's own watch-page AI disclosure is also checked before an automatic
winner is returned. This closes the observed Sadrican `By The Way` case: its
extractor metadata contained no AI declaration, while its player displayed
an AI badge. `youtube-content.ts` reads only the requested video's primary
badge and structured creation-disclosure section from `ytInitialData`. It
validates the video ID and English page structure and never executes page
scripts or scans unrelated recommendations for AI words. A preferred music
video is a separate upload and must pass its own check.

The shared selector checks at most four ranked uploads. A disclosed or
uncheckable upload is skipped and sorts after the others in later picks, with already checked audio retained if its
preferred video fails. Public requests have a five-second total deadline,
a 4 MiB body limit, two active requests and at most sixteen pending IDs.
Concurrent lookups for one ID share work. A bounded 256-ID process cache keeps
complete observations for one hour and explicit disclosures for one day;
network, consent, parsing and unsupported-structure failures remain retryable.
The check adds no requests to ordinary manual search or playback resolution.
It applies equally to Core radio, browser rooms and the Worker fallback.

Checked automatic suggestions retain a private versioned marker. Older pending
automatic suggestions without this marker are discarded before a new start,
including after restart. Manual queue entries remain intact. Resuming the
exact already-started Core recovery entry retains the existing recovery policy;
this change does not abruptly interrupt current playback. Public snapshots
omit the marker. No database schema migration is needed.

These are conservative metadata filters. A missing declaration is unknown, and
neither a Topic/VEVO name nor an official-looking title establishes human
authorship. The editorial lists are not provider provenance attestations. An
unlabelled or misleading upload can evade metadata checks, so this is not a
guarantee of zero AI audio. Explicit manual playback retains its existing behavior.
YouTube's disclosure can refer to visuals as well as audio; either kind excludes
that upload from automatic radio. The watch-page structures are undocumented,
so a provider change may temporarily reduce radio availability. A complete
page without a supported disclosure is an observation, not proof of human
authorship. See [YouTube's label explanation](https://support.google.com/youtube/answer/15447836?hl=en).

### Stored favorites and optional discovery

Core favorites use recognized recording identities from the private server's
stored favorite queries: YouTube IDs or canonical SoundCloud track URLs. Custom
favorite names and title substrings do not identify recordings. These identities
are parsed locally without following links or fetching favorite search text, and
only affect already admitted candidates. Genre, history, exclusion, visibility
and recording-version checks still take precedence. Browser rooms share the
diversity/cooldown policy without importing Discord favorites. Discovery and
cached descriptors are bounded, copied and stripped of unrelated nested fields
before they can enter matching.

For a single YouTube song, radio first reads YouTube Music's own mix for that song.
One flat yt-dlp lookup returns up to 40 related uploads and uses no Data API search
quota. The list is cached for 24 hours, and details load for at most 15 unheard songs
at a time. Every upload still passes the same content, style, history and visibility
checks. When at least four pass, the pick needs no Deezer lookups or discovery
searches. It may still look up the original song's genre and the chosen song's
music video, so a pick uses at most two searches.
Themed stations, SoundCloud songs and whole sets do not use the mix. A YouTube song
without a known artist or genre can still use its own mix, but no text searches.

When nothing is left, or only songs by the artist that just played, Core reads the mix
of one of the first songs in the original mix. That is one hop from the chosen song and
never further, with at most one new lookup for each pick and the same checks. The chosen
song remains the anchor.

Without enough mix songs, open catalogs supply the song relationships. `open-catalog.ts` identifies the
original song and artist at ListenBrainz (MusicBrainz and Apple's catalog help with names it does not know),
reads which artists the same people listen to, and puts those with the same genre tags first. Songs by the
nearest artists come from ListenBrainz, and top songs from Apple's public catalog. Neither needs a key. One song
usually costs five requests and is remembered for a day. All servers in one Core process share the pace that
ListenBrainz and MusicBrainz ask for: at most one request a second to each, with a User-Agent that names the
version and a public contact page (the `/support` page of `PUBLIC_SITE_URL`, or this repository). A lookup that
would wait more than eight seconds for its turn is given up, and no request starts more than twelve seconds after
its lookup began, because a skip in a website room waits for the answer. Lookups that began first are finished
first, so in a crowd some get an answer and the rest use the fallbacks below at once. A refusal from a catalog rests it for six hours. A
busy answer rests it for as long as it asks, or a minute, and so does a web page in place of data. While every
catalog is away, or finds nothing, radio uses the last good answer for up to 14 days and tries again every five
minutes. Shared listeners alone favour the biggest pop stars, which is why genre decides first. When the genre
tags cannot be read, the lookup counts as failed and nothing from it is kept.

Deezer is the fallback while it exists: its keyless API closes in January 2027. Core first searches it for the original artist and song, and continues only when Deezer lists that exact song by that artist. The [artist radio](https://developers.deezer.com/api/artist) then supplies a mix of the artist and related artists. The artist's top tracks are a bounded fallback. Artist popularity does not establish a relationship to an unrelated artist. Catalog matching must still identify the actual recording, and every playback result passes the same content, style, history and visibility checks. No key or provider account is required. Last.fm was used until December 2026, when its API began to require a paid subscription.

When every cached similar song is already known, Core can refresh that list in
the background. Selection continues through the existing search stages while
the refresh runs. At most one early refresh runs per provider instance at a
time, with at least five minutes between early attempts for the same song.

Successful nonempty recommendation results retain the 24-hour cache lifetime. Successful empty results expire after 60 seconds so later retries can recover. Errors are not recorded as successful empty results. Versioned cache keys prevent older data from bypassing the updated parser and policy.

The fixed limits per selection are one metadata-refinement search inspecting at most 12 results, at most 15 descriptors per catalog source, four combined catalog/station attempts in total with at most three spent on similar tracks or station searches, and two generic discovery searches inspecting at most 20 results each. A recognized station can use the remaining budget for named themed recordings. Other seeds retain original-artist recovery. At most 60 playback candidates are admitted to inspection. These count adapter calls and candidates, not every lower-level HTTP or extractor operation inside an adapter. Named-recording hydration stays sequential. The two generic discovery pools run concurrently and share overlapping metadata lookups.

### Decision and trade-offs

The previous separate selectors differed in fallback coverage, and the catalog path spent its first matching slots on recordings already in history. Keeping both orchestration paths would retain that inconsistency. Adding a separate recommendation service would introduce another operational dependency without removing playback matching or exclusion requirements. The shared selector reuses existing providers and makes candidate provenance, budgets and rejection reasons testable in one place.

Comparing multiple pools may use more provider work than returning the first acceptable upload. Fixed candidate and lookup budgets limit that cost; existing provider timeouts and shared-search coalescing remain in force. The selection budget is not a promise about end-to-end provider latency. Missing metadata can still leave no safe candidate, and synthetic acceptance fixtures do not establish personal taste, live provider coverage or audible Discord quality.

The candidate universe is still finite. Existing positive search/catalog caches can become exhausted by a long station history. This rebuild does not promise unlimited discovery or bypass provider quotas by repeatedly refreshing every rejected pool. Adaptive replenishment needs an isolated reproduction and request-cost measurements before changing that cache behavior.

The two existing discovery searches run concurrently after metadata/catalog
stages, while their results enter ranking in the original query order. A slow
pool therefore does not delay starting the other, and completion order cannot
change tie-breaking or the existing request/candidate budgets. Each failed pool
retains its own diagnostic and the other pool can still supply a safe result.

Core shares pending video metadata by ID within one Providers instance, including
overlap across distinct queries. Requests retain fresh playback entry IDs and
independent genre/catalog objects. At most 128 unique IDs are pending at once;
new IDs beyond that capacity receive a retryable busy error for strict callers
or are omitted for callers already allowing unavailable results. Existing
pending IDs can still be joined. Large lists retain sequential batches of up to
50 IDs, with at most three extractor fallbacks per batch. Each fallback settles
its own ID immediately, so a shared fast result does not wait for an unrelated
slow fallback. Errors and missing IDs leave no retained pending promise, allowing
a later retry. This does not cache permissions or broaden music relationships.

## Concert radio

A whole set (20 minutes to 6 hours, not a live stream) is followed by another
set, never by a single song. Core reads the performer from the set title or
channel, or from our own festival library when the set is in it, and asks the open catalogs
(then Deezer) for related artists. Performers already heard come last. The library answers first:
the newest unplayed set by each of these artists, then other performers from the same festival and
year. Without related artists that means the performer's own other sets, but not two of them in a
row. Core looks up at most four library sets for each pick and spends no search on them. A set that is
gone or fails the content check is tried last from then on. Only when none of the four can be used does
Core search YouTube for `<artist> live set`, for at most three artists. A pick has four content checks
in all, so when the library sets used them up, it ends without a set and the next pick tries others.
A candidate must be a full set by that performer, not played recently, embeddable, not a reaction
or trailer, and pass the same AI-content check as songs. Discord and rooms run by Core share this;
the website's own fallback has no concert radio. The pick carries the server's relation token;
rooms and the engine accept a set only with it.

Live tests found three catalog problems that are fixed: an upload credits every
artist ("Kygo & Imagine Dragons") while Deezer names the lead artist; a renamed
artist ("Karpe Diem", now "Karpe") needs a title-only search; and a genre label
or copyright-free library upload must not outrank a known related song. Catalog
songs without an acceptable upload are remembered for the Core run, so the next
pick tries new ones, and the window holds 50 songs from Deezer's 100-song radio.

A song counts as missing only when every upload found for it could be checked. If
a lookup failed, the song is tried again later, after songs not yet attempted, so
an outage cannot keep radio on the same few songs. Discord radio and website rooms
share this memory. Radio matches only uploads that also pass its own recording
check; playlist imports keep choosing the closest match.

## Seed lifecycle

Discord Core stores the original track in the server's private SQLite state. Browser rooms store it in their private room JSON. Both survive service restart. Queueing a manual song leaves the current original intact until the queued song becomes current; a direct play selection changes it immediately. Pausing, seeking or toggling radio does not change the original. An explicit Core stop clears it.

The current song and recent history are still excluded from selection, even when they differ from the original. Normal Discord music and concerts preserve their visibility boundaries. The original seed is not added to public room snapshots.

Older browser rooms can recover the last explicitly marked manual song from history. When an older installation has no original seed or identifiable manual history, the earlier choice cannot be reconstructed reliably. Choose the intended starting song once after updating; subsequent automatic tracks retain that choice.

## Similarity evidence

- A specific genre such as electro house or progressive house can support recommendations across artists. Conflicting explicit styles are rejected.
- Songs with several genre labels fit when one label is shared. Pop fits its named subgenres. Labels such as EDM, Dance and Electronic only conflict with metal, country, jazz, punk, rock and reggae.
- Broad pop/rock tags alone do not establish that another artist belongs in the station. A named-artist seed explicitly tagged House can also discover other named artists explicitly tagged House. Conflicting subgenres and all content/recording checks still apply. The existing two-search budget covers genre discovery and an artist fallback; the original station anchor remains fixed.
- Browser rooms can refine a missing or broad House genre from another upload of the same recording. Artist, song identity, version labels and duration must agree. A tutorial, cover, conflicting style or alternate instrumental cannot supply that metadata. The accepted recommendation retains private proof tied to the original video ID, so reloading or advancing a prepared queue does not discard the learned relationship. That proof is removed from public snapshots.
- Core can use Deezer's artist radio for the original song's artist. It is provider evidence, not a measured audio similarity guarantee. Matched playback videos still pass content, style, history and visibility checks.

An uploader label, including `Official`, `Topic` or `VEVO`, cannot override a different artist in an explicit `Artist - Song` title. A specific Topic or VEVO channel can supply the artist when the title contains only the song or a recognized recording suffix such as `2024 Remaster`. Shared publishers such as NCS and Various Artists are not artist evidence. Unknown upload channels need an explicit artist title, specific genre or validated catalog relationship. Ambiguous title separators remain a metadata limitation. Old unfiltered Last.fm cache entries are not reused by the updated selection policy.

An `Artist: Song` prefix can also identify the artist when it matches the named uploader or catalog artist. A colon inside an ordinary song title is preserved. Featuring, feat. and ft. share composition identity for repeat exclusion; exact-recording refinement still compares the featured credits so a guest version cannot silently replace the solo recording.

The yt-dlp fallback distinguishes a structured artist list from a comma inside one artist name. It uses one validated listed artist, or an exact named-uploader match in a multi-artist list, for private catalog identity. Public display credits stay intact. Missing, malformed or unconfirmed lists retain the original artist string rather than guessing a lead artist.

When validated complete credits match the original combined artist string, private catalog metadata retains that exact full-credit alias. Older persisted originals and recording history can still match it after artist refinement. One overlapping collaborator or a shared credit list does not establish artist identity. This requires no history migration, and catalog aliases stay out of public state.

When a still-valid catalog match outlives its video metadata, a refresh may retain that cached private credit only for the same verified recording and canonical artist. A changed recording, source, version, featured credit or incompatible duration cannot inherit it. Untrusted aliases supplied by a catalog request are never proof.

## Music filtering

Automatic candidates must be finite, non-live songs between 90 and 600 seconds. YouTube video metadata and the yt-dlp fallback retain explicit music-category evidence. A known non-music category excludes automatic selection, including on the website fallback; absent category metadata remains unknown and can use the other evidence above. Search and metadata cache versions prevent older results from bypassing this check. Manual playback remains available for non-music videos.

Searches, metadata learning, catalog matches and prepared radio entries reject instructional and non-song titles, including tutorials, procedural how-to phrases, production lessons, DAW projects, step-by-step videos, reactions, interviews, vlogs, gameplay, covers, remakes and long sets. Filtering uses the song portion after a recognized artist prefix, so an artist name such as The Trailer Park Troubadours is not mistaken for a trailer. Real song names such as Music, How To Love, Live Forever and Cover Me remain usable, including Topic uploads. Live and cover upload labels are checked in their format context; the provider's actual live flag still excludes a candidate.

Provider genre evidence uses complete genre tags, optionally followed by `music`, or explicit Genre:/Style: description lines. A free-form artist tag such as `Daft Punk` is not a punk genre label. R&B and DnB aliases normalize to the existing R&B and drum and bass categories; broad R&B still does not prove cross-artist relevance. Updated Core and website cache versions bypass older parsed genres.

Compound taxonomy tags split at slash, comma or semicolon boundaries before complete-label matching, so `Hip-Hop/Rap`, `R&B/Soul` and `Drum & Bass/Jungle` retain their recognized genre. Existing genre priority and broad-genre restrictions still apply. Featured-credit annotations cannot supply genre proof. Live or cover upload labels also remain excluded when followed by a chain of format labels such as `Official Music Video`, `HD` or `HQ`; ordinary song words in `Live Forever` and `Cover Me` remain valid.

Explicit demo upload labels are excluded from automatic selection. Demo and promotional annotations do not turn the original composition into a new song for repeat detection. Dated live-performance suffixes remain unsafe even when the provider reports `live: false` for a previously recorded video. Manual playback is unaffected.

Older queued automatic entries are checked again before playback or crossfade preparation. Manual selections are preserved. Title and metadata filtering is conservative and can reject a valid upload; incomplete or misleading provider metadata can still affect selection. When no safe candidate is found, existing cooldown, retry and playback-preservation rules apply instead of choosing an unrelated result.

Browser rooms try a specific genre search first and fall back to the original artist when known. Both searches retain the same content, style and recording exclusions. A host can explicitly retry radio while the current song is playing: an eligible result prepares the next song without restarting the current playback clock. An empty retry reports an actionable error and retains the current song, with a 15-second cooldown before another automatic attempt. Explicit retries remain available during that cooldown. Both Core and the website fallback retain revision checks, so a late result cannot replace a newer manual queue or radio-off command.

Room recommendation logs contain a sanitized `room-radio` diagnostic: selected, empty, filtered, provider-error or insufficient-metadata; the recognized seed genre; whether an artist was identified; metadata-refinement status; and search/candidate counts. They contain no room identifiers, song titles, queries, credentials or provider error text. An empty provider response differs from candidates rejected by policy and from all recommendation searches failing. Metadata-refinement failures are recorded separately and retain conservative artist matching. Cached provider data still follows the existing metadata cache versions and is revalidated by the same selection policy.

## Repeats, rejection and explicit replay

Radio compares recording names as well as video IDs. Normalization recognizes alternate uploads, remasters, radio edits, instrumentals and remix labels. Names containing commas retain their full artist identity. Two different known artists can have different songs with the same title, such as Oasis and Adele's Hello; unknown artist identities retain conservative title exclusion. Named remixes without brackets are compared against known originals; this is a conservative metadata rule, not an audio fingerprint. Candidates are ranked before duplicate uploads are collapsed, allowing the better official upload to win.

Core checks its last 100 public playback records and retains a bounded private history of canonical catalog metadata. Public history continues to omit catalog, requester and recommendation-proof fields. This prevents a matched song from reappearing merely because its YouTube title differs from its catalog title. Browser rooms check current playback, history, removed suggestions and earlier prepared queue entries. A paused song is still current and is excluded even before audible playback is recorded.

Core also supplies the active track directly to selection before its first consumed segment is recorded. This matters when an automatic song differs from the original manual seed: an alternate upload of that active recording must be removed before choosing a winner, so it cannot hide another eligible song and then fail only at the engine's final guard.

Skipping an early automatic song or removing a prepared suggestion records both its ID and song metadata. Core exclusions last seven days and are capped at 200 entries per server; room exclusions are bounded by the room's private state. Clearing or removing a suggestion permits a new lookup instead of retaining the previous successful lookup's infinite retry delay. Undo lifts the restored suggestion's removal exclusion while retaining unrelated exclusions.

These exclusions apply to new automatic choices. Manual requests, explicit unskip and saved-queue replay, and queue looping preserve the user's replay intent. A checkpoint can resume the exact previously active entry despite its presence in history. Numbered skips retain their requested target when an unsafe older suggestion is removed from the queue. Normal Discord queues, public concerts and other servers retain their existing separation.

## Validation

The radio suites cover original-seed drift, broad-pop mismatch, instructional candidates, category loss on provider fallback, alternate recordings, private catalog identity after restart, weak and unsafe Last.fm matches, uploader ambiguity, learned genre persistence, current and historical duplicates, skip/remove/undo, explicit replay and exact checkpoint recovery. The D1 suite exercises the actual website fallback and refresh of older search metadata. Existing stale-revision, late-result, manual-queue, voice isolation and real FFmpeg suites remain part of `npm run check:all`. Check the current PR and CI runs for the result on a specific commit; older test counts are not evidence of current deployment.

Ordinary CI uses controlled metadata, providers, databases and audio. Separately, [public real-catalog checks](RADIO_REAL_CATALOG.md) record dated anonymous provider probes, actual short decoding results and real-name policy regressions. Those checks do not certify sustained provider availability, musical taste or audible Discord quality. Follow [operations](../services/core/PUBLIC_RELEASE.md) to update both Core and the website together, then verify the intended station on the deployment host before release.

## When no song is ready

Discord radio looks for the next song early. A failed or empty lookup is retried after 15
seconds twice, then after 1, 2, 4 and at most 5 minutes, with at most eight lookups for one
song and one more when it ends. If the music stops because nothing was ready, for example
after two quick skips, radio gets eight new lookups and the next pick starts by itself. It
does not start after Stop, in an empty channel, or while a requested song is being found,
and it does not follow a live stream or a loop. The Discord card says that radio is looking
only while it is. A pick that never gives sound is excluded without counting as a skip of
its artist. After one, the next pick is found only when the current one is heard, and
repeated broken picks wait from 15 seconds up to 5 minutes, so a music source that refuses
everything is not asked in a loop.
A new manual song removes waiting picks that belong to the previous one.

## Skips in browser rooms

A room teaches the same ranking what people skip. A radio song counts when the host presses
next, or the votes to skip are complete, after its first five seconds and before half of it
was heard. A chosen song, a song that ended by itself, a radio pick removed from the queue and
a video the presser's own player could not show do not count. The room keeps the last 40 in
its private state for the ranking's 24 hours. They are never part of a room snapshot and go
when the room does.
