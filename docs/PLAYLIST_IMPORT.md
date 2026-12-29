# Import YouTube and Spotify playlists

Open **Evenings** and use **Import a playlist**, or paste a playlist link into
the ordinary music search and submit it. Search opens the import form with that
link filled in. **YouTube / Spotify Playlist** beside search opens the same form.
Choose **Load playlist** to start the metadata import. Loading alone never adds
tracks, starts a player, changes the queue or replaces saved evenings.

Supported references are public YouTube playlist links, YouTube watch links with
a `list` parameter, Spotify playlist/album links and supported `spotify.link`
shares. A YouTube watch link with both `v` and `list` imports the playlist rather
than only the currently selected video. Provider links are normalized to fixed
HTTPS hosts; arbitrary URLs, credentials and explicit ports are rejected.

The preview keeps up to 500 available entries with 20 per page, recording titles
and artists, a link back to the source and explicit selection. A 134-entry list
therefore remains available across seven pages. Unavailable, duplicate or
unmatched entries are reported. If an import reaches a limit or Spotify exposes
only partial embed metadata, the preview is marked partial. The application does
not claim it has imported the full source when that cannot be established.

The existing queue capacity remains 50, including pending browser-room requests.
Choose the tracks to add, or use **Select first …**, then **Add … selected to
queue**. The current room's remaining capacity is displayed and enforced by the
selection. Remaining source entries stay in the preview for later selection.
Server authorization, revision checks and queue limits remain authoritative if
another listener changes the queue. Queue additions are sequential; an unavailable
track can leave a reported partial addition. Leaving or switching the room stops
further additions. Existing music and saved evenings are preserved.

## Connect Spotify

With `SPOTIFY_CONNECT_CLIENT_ID` set, the library offers **Connect Spotify**. The
listener signs in at Spotify (authorization code with PKCE), and the browser talks
to Spotify itself. The access is renewed while the page is open and is gone when it
closes. No Afterparty server receives it. Once connected, the listener can:

- load what is playing now, liked songs (newest 200), recent songs, the top 50 of the
  last four weeks or of about a year, and any of their own or followed playlists and
  saved albums. The songs go through the same preview as a pasted link;
- paste a playlist or album link and have it read with their own access, which also
  opens private lists. If that fails, the link is loaded as before;
- save the played and queued songs, or a saved evening, as a new private playlist.
  Every song is searched for by name and compared more strictly than for an import: another edit, part or live version is left out.
  Sets over 15 minutes and live videos are left out, and what was not found is listed;
- press **+** beside the song that is playing to put it in Liked Songs, or take it out
  again. The answer names the song that was matched.

Spotify sets the limits. A Personal app serves its owner, who needs Premium, and up
to five others added under **User Management**. All its requests share one unpublished
allowance, so answers are kept in the page and a refusal is shown instead of asked
again. Playlists that Spotify makes itself are closed to apps and are not listed.

Spotify's [Developer Policy](https://developer.spotify.com/policy) decides what is not
built here: no Spotify audio in a room, no use in games, no combined taste profiles,
and nothing from Spotify goes into an AI model.

## Source and resource behavior

The connected Core handles metadata preparation through `/v1/playlists`, behind
the existing authenticated website bridge. YouTube uses paginated playlist
metadata or a bounded yt-dlp metadata fallback. Spotify uses its existing catalog
reader and recording matching; no Spotify audio is streamed or added to the quiz.
The ordinary bot's configured playlist limit is unchanged.

Imports return a job immediately so long Spotify matching is not held inside a
single website request. At most two jobs prepare simultaneously, with a
three-minute deadline, 500-entry limit and at most 32 retained jobs. Jobs expire
after ten minutes. Cancelling or shutting down aborts work and prevents late
results from being published. Work that ignores cancellation retains its running
slot until it settles. Finished jobs contain sanitized public recording metadata,
without provider credentials, private matching proof or arbitrary upstream URLs.

Read/cancel requests require a random job ID and capability, sent only in JSON
bodies. Capabilities stay in component memory and are not written into URLs or
browser storage. The website rate-limits imports separately from search and room
playback. Opening or filtering the built-in festival catalog does not start an
import. Imported playlists are previews, not automatic additions to that curated
official-source catalog or the private quiz pack.

Tests use controlled 134-entry YouTube pagination, Spotify metadata and isolated
local queues. They do not establish that a particular live provider playlist is
currently public, complete, available in a territory or browser-playable. Provider
errors are displayed without silently substituting one search result.
