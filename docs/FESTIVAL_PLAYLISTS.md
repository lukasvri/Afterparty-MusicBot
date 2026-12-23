# Festival concert playlists

The source candidate contains **1,115 source-backed recordings across eight event or venue families
and 23 event/year groups**. Open **Library & playlists**, choose **Festival
concerts**, then select the festival and performance year. Search by artist,
recording title or stage, and browse 20 sets per page. Every indexed set remains
reachable; the page limit is not an inventory limit.

**Sets** in the menu (`/sets` for sharing) has the same recordings on a page of their own, by
festival, year and artist. A set plays in a new private room, joins the queue of the open room, or
opens [the concert page](../apps/web/src/routes/discord/+page.svelte) with one press left to add it
in Discord. Opening a link never changes a queue. The page and the front page read
[a compact index](../lib/set-index.json) without sources and evidence. After changing the catalog,
run `npm run festival:sync`; `scripts/festival-sets.test.ts` fails while the index differs, and
`apps/web/tests/set-index.test.ts` checks that both find the same sets.

[The canonical catalog](../lib/concert-catalog.ts) owns recording links,
performance years, attribution and evidence. This document records source
coverage instead of duplicating the full recording inventory.

## Recording eligibility

Include only official video recordings that show the performance at the listed
event and year. Verify the source through the artist, the festival, or an
authorized broadcast partner. For additions outside an official concert video
index, check both the publisher and representative footage. A title, thumbnail
or verified channel alone does not establish that the upload shows the concert.
Exclude fan uploads, mirrors, audio with a still image, trailers and recaps.

## Source coverage checked in October and November 2026

| Festival | Year | Catalog recordings | Coverage |
| --- | --- | ---: | --- |
| Red Rocks Amphitheatre | 2026 | 1 | [Alesso's official full set](https://www.youtube.com/watch?v=MI-I3utRjpE) |
| Red Rocks Amphitheatre | 2025 | 2 | Martin Garrix's official solo and Alesso B2B recordings |
| Tomorrowland Brasil | 2025 | 3 | Selected full sets by Axwell, Alesso and DubVision B2B Matisse & Sadko B2B Third Party from [Tomorrowland's channel](https://www.tomorrowland.com/article/tomorrowland-brasil-2025-full-sets/) |
| Tomorrowland Winter | 2026 | 5 | Four selected sets from the [2026 livesets playlist](https://www.youtube.com/playlist?list=PLoSIOFPSXQoMBTGDqYPiTP7CP_PlxC5jB) and the [official Afrojack B2B R3HAB set](https://www.youtube.com/watch?v=VOCAVAYa79Q) |
| Tomorrowland Winter | 2025 | 3 | Selected official full sets by Axwell, Afrojack and W&W from the [2025 livesets playlist](https://www.youtube.com/playlist?list=PLoSIOFPSXQoOx5SBOrejTmvsC6wJhUvl1) |
| EDC Las Vegas | 2026 | 116 | All 116 video links in the [official source index](https://lasvegas.edc.com/2026-sets/) |
| EDC Las Vegas | 2025 | 86 | All 86 video links in the [official source index](https://lasvegas.edc.com/2025-sets/) |
| EDC Las Vegas | 2024 | 52 | Matching recordings with metadata and successful oEmbed responses from 55 entries in the [official Insomniac playlist](https://www.youtube.com/playlist?list=PLtZ1Nsu2D5r1pzumunDE64DBB6eSXmflw), checked 8 November |
| EDC Las Vegas | 2023 | 26 | All 26 embedded videos in the [official source index](https://lasvegas.edc.com/2023-sets/) |
| Creamfields | 2024 | 24 | All 23 matching-year videos in the [24-entry official index](https://creamfields.com/2024_live/all-streams/), plus the official Beatport CAMELPHAT upload |
| Tomorrowland Belgium | 2026 | 137 | All 134 named source entries plus three existing uploads outside the playlist |
| Tomorrowland Belgium | 2025 | 109 | All 108 named source entries plus one existing upload; one unavailable source entry omitted, cause unspecified |
| Tomorrowland Belgium | 2024 | 124 | All 123 unique named source entries plus one existing upload; 17 duplicate occurrences deduplicated and three private videos omitted |
| Tomorrowland Belgium | 2023 | 97 | All 96 named source entries plus one existing upload; three private videos omitted |
| Tomorrowland Belgium | 2022 | 134 | All 133 named source entries plus one existing upload; ten private videos omitted |
| Ultra Miami | 2026 | 47 | All 47 oEmbed-backed YouTube entries from the [48-row official year page](https://ultramusicfestival.com/live-sets/season/2026); one other video has embedding disabled |
| Ultra Miami | 2025 | 32 | All unique YouTube entries from the [34-row official year page](https://ultramusicfestival.com/live-sets/season/2025); two repeated links listed once |
| Ultra Miami | 2024 | 46 | All YouTube entries from the [47-row official year page](https://ultramusicfestival.com/live-sets/season/2024); one SoundCloud audio source is outside this browser video catalog |
| Ultra Miami | 2023 | 33 | All YouTube entries from the [33-row official year page](https://ultramusicfestival.com/live-sets/season/2023) |
| Ultra Miami | 2019 | 22 | All YouTube entries from the [28-row official year page](https://ultramusicfestival.com/live-sets/season/2019); six SoundCloud audio sources are outside this browser video catalog |
| Amsterdam RAI | 2023 | 8 | Seven matching-year sets from the 13-result official STMPD RAI search, plus the existing Garrix IDEM recording; six search results identify 2019 and remain in that year |
| Amsterdam RAI | 2019 | 7 | All seven entries in Martin Garrix's official THE ETHER playlist, preserving the existing Garrix recording; not every scheduled performance |
| Amsterdam RAI | 2018 | 1 | Official Martin Garrix ANIMA recording; not a complete event archive |

A checked source index is a bounded snapshot of that publisher's linked videos,
not every performance at the festival or every official upload elsewhere.
Named uploaders remain explicit where individually checked. New festival-index
records identify the festival that links the recording, without inventing the
YouTube uploader's identity. Distinct performances are retained; repeated links
to the same recording are deduplicated within an event/year.

The [31 October Tomorrowland audit](FESTIVAL_SOURCE_AUDIT_20261031.md) independently
enumerates all five publisher playlists: 628 returned entries, including 17
duplicate occurrences and 17 entries without title/duration. The 594 unique named
recordings all identify the matching performance year. Existing curated entries
take precedence, including seven recordings outside those lists. All 290 earlier
catalog records and their evidence remain unchanged; 573 recordings are added.
The 17 entries initially lacked metadata. Follow-up watch pages identify 16 as
private and one as unavailable with an unspecified cause. Included recordings'
playback, embedding and territory remain runtime checks, not playlist claims.

The [EDC Las Vegas 2024 archive](https://lasvegas.edc.com/2024-sets/) advertises
57 sets. The linked Insomniac playlist reported and returned 55 unique entries on
8 November. The Dom Dolla video title identifies 2023, so the 2024 group excludes
it. Two other entries had no title or duration and returned HTTP 403 and 404 from
YouTube oEmbed. The 52 included entries have positive durations and successful
oEmbed responses. Lilly Palmer's title omits the year, and the
[published Neon Garden recording](https://music.apple.com/us/album/lilly-palmer-at-edc-las-vegas-2024-neon-garden-stage-dj-mix/1754253930)
identifies the matching 2024 performance. Runtime playback remains a separate check.

The [Ultra audit](ULTRA_SOURCE_AUDIT_20261031.md) follows the official season
routes rather than the first page of the unfiltered archive. It reconciles 190
rows with 180 metadata-backed YouTube recordings, two repeated occurrences,
seven unsupported SoundCloud audio sources and one oEmbed failure. A follow-up
watch page identifies the latter recording but reports embedding disabled, so
it remains omitted. All seven earlier Ultra records remain unchanged; 173 recordings are
added. Edition evidence comes from the explicit season and returned performance
title/date, never an upload date. The source-audio URLs remain in the audit and
source omissions without implying support in the YouTube room player.

Creamfields' [Eli Brown 2024 page](https://creamfields.com/2024_live/friday/steel-yard/eli-brown/)
embeds [a recording identifying 2023](https://www.youtube.com/watch?v=Bz3StgzmGos).
It is excluded from the 2024 inventory. The additional
[CAMELPHAT recording](https://www.youtube.com/watch?v=bVF_7IiTAsI) is published by
Beatport and describes its Creamfields 2024 Steel Yard performance. Source-count
and sorted-video-ID digest tests protect the seventeen enumerated snapshots against
accidental lost, replaced or misplaced links.

The [RAI audit](RAI_SOURCE_AUDIT_20261031.md) reconciles the complete seven-link
THE ETHER playlist and the thirteen-result STMPD RAI channel query. Six of those
search results belong to 2019; seven belong to 2023. The existing IDEM video is
retained outside that query, and all three original RAI objects remain unchanged.
Thirteen STMPD recordings are added. Public watch metadata confirms their IDs,
titles, positive durations and allowed embedding at capture time. Actual
embedded playback and listening remain separate checks.

## Browse the larger Tomorrowland source playlists

Each existing Tomorrowland year has **Preview source playlist** in the festival
browser. It starts the existing [metadata importer](PLAYLIST_IMPORT.md), fills
its URL and moves focus to the import form. Loading never enqueues or autoplays.
Choose available entries explicitly after the preview completes.

| Year | Playlist reference | Discovery evidence |
| --- | --- | --- |
| 2026 | [Liveset playlist](https://www.youtube.com/playlist?list=PLeeZgE3_zp1w) | 134 returned entries; Tomorrowland channel metadata and matching edition title |
| 2025 | [Liveset playlist](https://www.youtube.com/playlist?list=PLoSIOFPSXQoN-uoi-Bn6R4JA8C4beRJsU) | 109 returned entries; Tomorrowland channel metadata and matching edition title |
| 2024 | [Liveset playlist](https://www.youtube.com/playlist?list=PLoSIOFPSXQoO6Y2EaUcVcBXQm7pkkY0n3) | 143 returned entries; Tomorrowland channel metadata and matching edition title |
| 2023 | [Liveset playlist](https://www.youtube.com/playlist?list=PLoSIOFPSXQoOZSSYZtdmZzagDK9kNfUsu) | 99 returned entries; Tomorrowland channel metadata and matching edition title |
| 2022 | [Liveset playlist](https://www.youtube.com/playlist?list=PLoSIOFPSXQoNFQ1nzaPy90MAt94vqJDb4) | [Official Tomorrowland press announcement](https://press.belgium.tomorrowland.com/tomorrowland-2022-full-sets-now-available), whose Livesets link resolves to this matching-year playlist |

The linked audit records title, publisher, entry counts and the returned ID
inventory as captured on 31 October. These bounded snapshots do not establish
every performance or continued availability. The importer still requests up to
500 fresh entries through bounded pagination, shows 20 per page and labels
partial results. It does not silently promote new imports into the catalog.

## Queue and playback behavior

Add one set, the complete listed year when it fits, or an explicitly labeled
capacity-sized batch. Existing current, queued and pending tracks are skipped.
Browser rooms reserve their 50-entry capacity for queued tracks and pending
requests. Website additions retain a 50-track selection budget; Discord also
enforces the selected server's configured playlist limit. Larger festival
inventories remain available for later batches.

Additions preserve current playback and saved evenings, use fresh queue revisions
and stop on errors or a room/server switch. A partial result is visible; retrying
is explicit. Adding to an empty connected Discord queue retains its existing
behavior of starting the requested music.

Amsterdam RAI IDEM belongs to 2023 although its official upload appeared in 2024.
Upload dates never substitute for performance years. No duration, embedding,
regional access or audible playback guarantee is inferred from a source link.
The game pack remains separate: see [private quiz setup](GUESS_CATALOG_SOURCES.md#prepared-edm-festival-hits-pack).

## Remaining inventory work

RAI's checked publisher sources are now enumerated, but they do not cover every
scheduled performance. Official running orders show separate 18+ and all-ages
events, and the 2019 program names additional acts without distinct recordings
in these inventories. A single Garrix recording is not duplicated to represent
both shows. No additional 2018 concert recording was found in the checked
sources. Complete event archives beyond these bounded sources remain unproven.
Tomorrowland has enumerated playlist snapshots, with 16 private videos and one
unavailable video retained as explicit omissions. Ultra has enumerated official
season-page snapshots, with one video whose embedding is disabled and seven
SoundCloud audio sources outside the concert video catalog. The [official 3LAU
2019 YouTube upload](https://www.youtube.com/watch?v=Ny5IG2kXg88) is also excluded.
Its sampled storyboard frames repeat the same image, so the upload does not
establish concert footage.
These lists are not evidence of all performances or all separate official
uploads; the seven existing outside-playlist recordings illustrate that limit.
Complete those source inventories before claiming every set from every existing
festival/year. Metadata checks and synthetic browser tests do not establish
provider/CDN reachability or real-device listening on the intended installation.
