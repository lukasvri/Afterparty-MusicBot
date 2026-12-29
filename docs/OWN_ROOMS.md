# Your own video room

[Documentation](README.md) · [Party experience](AFTERPARTY_EXPERIENCE.md) · [Architecture](ARCHITECTURE.md)

Create a browser room from the welcome screen, search for music and share its link. No account or Discord connection is required. Rooms start with link-only access; the host can choose public listing. Each room has its own queue, permissions and playback state, separate from every Discord server.

## Share and manage

The creator receives a private host credential. Keep it safe: a room code identifies the room, but does not grant host control. Normal shared links and QR codes contain the room code only.

Adding a song and voting for one work although somebody else just changed the room: the song is checked against the queue as it is now, for duplicates, space and approval. Every other action still names the revision the person saw, and is refused when the room has moved on. The website fallback tries a colliding addition or vote at most three times.

Hosts can control playback, order the queue, moderate requests and choose room settings. Guests can request music and participate in queue votes. In a new room the songs with most votes play first, chosen songs stay ahead of radio, and equal songs keep their order. A song the host moves stays where it was put. The host can turn that off on the **Room** tab; older rooms keep their order until it is turned on. Hosts can invite cohosts or transfer ownership using room-specific, single-use invitations. Ownership transfer revokes old cohosts and outstanding invitations. See [authority and privacy](AFTERPARTY_EXPERIENCE.md#authority-and-privacy) for the exact access boundaries.

Host credentials and preferences are saved locally. When browser storage is blocked, the current page keeps them in memory and offers a private recovery-link download. Keep that link to recover control after a reload. Invitation and recovery links contain private credentials; ordinary room links do not.

## Playback and radio

Core owns room progression when connected. Songs people chose play to the end of the queue even if every browser disconnects. Radio waits for people: when nobody has been in the room for ten minutes and only radio is left, the room holds at the end of its song and Core looks nothing up. It goes on by itself within a second or so of somebody returning, or as soon as radio has found a song. An open live stream, a read of the room and a command all count as being there, so a device that only polls keeps the radio going. The administrator's room list does not. Nobody loses the ten minutes to a restart of Core. A room that has ended is deleted from Core's database within an hour.

When the disk is full, a room still moves on to its next song. Core holds that change in memory until it can be saved, and a command from a person is refused because it cannot be kept.

Without Core, the website fallback advances expired tracks when a room is read; it does not provide unattended progression without requests. Live streams require an explicit skip.

Manually queued tracks take priority over radio. Radio is enabled by default, can be switched off by a host, and prepares an embeddable recommendation while the current track plays. Rooms use the same related-song catalogs as Discord radio, so radio can move to other artists that suit the original song. Explicit genre metadata also helps selection; when neither applies, selection falls back to the original artist. Recent room history helps avoid repeats. Provider availability can leave the room without a suitable recommendation.

The original manually selected song remains the radio seed across automatic tracks and service restarts. A newly selected manual song replaces it when it becomes current. Broad genre labels alone cannot justify unrelated artists. Searches and saved automatic suggestions share the instructional-video filter. See [radio selection](RADIO.md) for the exact lifecycle and provider evidence.

Early skips share an in-flight radio lookup instead of starting a duplicate search. Failed or empty lookups use a cooldown before retrying. A failed skip keeps the current track intact; failed automatic radio ends a completed track cleanly. Every asynchronous result checks the room revision, so a newer pause, queue edit or radio toggle wins.

## Fast starts

A press on play, pause or next reaches Core in one request. A new video waits until everybody can hear its first
second: every device tells the live stream how late its own player starts (`lead`, in milliseconds), and Core waits
for the slowest one plus the time the news needs, between 0.6 and 1.5 seconds. One device without a measurement
means the full time, and so does a device that lost its stream in the last 15 seconds. A song that ends between Core's half-second checks is followed by a timer.

## When Core is away

A room follows a live lease of five seconds, and an expired lease stops the video. There is one
exception. When the website says that it could not reach Core (`CORE_OFFLINE`: no connection, no
answer within 2.5 seconds, or the tunnel's own 502, 504 or 520 to 530), nobody can change the room either,
so there is nothing newer to miss. The video then goes on by the clock it already has, for at
most two minutes in one outage. All room controls are off meanwhile, and a quiet line says that the
room service is restarting. Core saves the position as wall time, so the room is at the same
place when it returns: the page takes over the new `syncEpoch` without loading or seeking the video.

Everything else stops the video as before: a refusal by Core itself, a rate limit (429) unless the
room already plays on without Core, lost access, a device without network, and a device that slept. A paused room stays paused. A song
that ends during the outage waits for Core.

## Reactions

Reactions arrive on the live stream every listener already has, without a name. Only the first press asks for a
short-lived pass. They rise beside the video, or pass behind it and out over its top where there is no
space beside it. In theater mode and full screen the video covers that background, so there they rise
over the video. They never take a click from it. This is the owner's decision, see the end of the part on the player's own controls.

## The light of the page

The page takes its colours from the video. A page cannot read the picture or the sound of a YouTube
player, so the light comes from the cover and the three stills YouTube publishes of every video. It moves
between them with the song. Live streams and other sources use the cover only. When animations
are off it does not drift, and only follows the song in small steps.

## Start video and sound

The website starts the official YouTube player automatically when you join a music
room with a video, including through a room link or reload. The [code on a
TV](#the-code-on-a-tv) is the exception. Adding or approving
the first song starts an empty room on its shared clock. Later additions queue
behind the current song and preserve its playing or paused state. Pending guest
requests still require host approval. If your browser blocks automatic sound,
choose **Enable audio**. Saved local volume and mute preferences still apply.
The player's own controls handle playback, volume, quality, captions and fullscreen.
YouTube keeps them in the corners of the video, with the quality behind the gear in the
top right one. In theater mode the video is as large as the window allows, and
what is left is black. With a mouse, a small button to leave stands on the video,
next to the volume, with a button for the reactions beside it. **Video only** has its way out
there too. These buttons leave together with YouTube's when the mouse has been still for three
seconds, and moving it or pressing a key brings them back (`VideoIdle.svelte`). They stay while the
video is paused. Escape always works. On a touch screen the buttons stand beside the video or above it. Together with the reactions these
are the only things of ours on the player. YouTube's ordinary terms allow nothing there. The owner
says that YouTube has given permission, so keep these few and never cover YouTube's own buttons.
**Next track** remains a queue action. Browsing Open rooms keeps the
video playing in a corner, or across the bottom of a phone, at no less than 200
by 200 pixels, with a button back to the room. On a narrow screen that is also low, such
as a phone with its keyboard open, it stands after the list instead of over it. The rest of the room cannot be
pressed until then, and a local pause is kept. Reconnect replaces a failed live stream and rereads
room access without replaying playback commands or discarding saved ownership.

If the browser detects a discontinuity between its device clocks, it pauses the
old timeline and reconnects. It retains the room and saved credentials, but
requires a fresh access check and live-clock sample before following live
playback again. A current shared pause or revoked host role remains effective.
This does not change the synchronization mode or its correction thresholds.

Hosts can use native play/pause/seek to update the shared timeline. Shared commands
still require current host authority and queue revisions. Native events without
provable user activation cannot issue shared commands. Guest pause stays local;
resuming returns to the host's timeline. A guest cannot resume a room paused by
its host. Volume and mute always affect this device only.

If browser autoplay is blocked, use **Enable audio** in the player message.
Browser policy, buffering and video availability still affect each viewer.
**This device** on the **Room** tab groups sync mode, resync, reload, help with the
video quality and diagnostics. Public concerts have it on the **Concert** tab, with
device timing calibration. See [native player rules](AFTERPARTY_EXPERIENCE.md#native-player-and-the-shared-clock).

Every screen has the same four tabs: **Queue**, **Search**, **Library** and **Room**.
**Room** holds the rules for the music, the people, shared moments and this device.
Guest requests, clearing the queue and votes to skip are on **Queue**.

On a phone the video stays on top, at least 200 by 200 pixels, with the song and
its progress beneath it. The tabs at the bottom switch the part between, each keeps
its text and its place, and the on-screen keyboard only takes space from that part.
**Room** also holds the name, the invitation and the links to the rest of the website.
One button beside the song opens the reactions. Turned sideways, the video stands
beside the tabs.

**Invite friends** opens beside the video, over the tabs on a phone, and the video
stays where it is. **Share** opens the device's own share sheet where the browser
has one, and **Copy link** is always there. Only the public link is shared.

A search, a playlist preview and unfinished text are kept while another tab is open. Saved evenings stay on this
device and can be edited or imported/exported; they are not account-synchronized.

The queue shows covers and its total time. A `+` after the total means that a
live stream or unknown length is not counted. Shared links show a general
invitation when pasted in chat apps. The preview never contains the room's name,
code or music.

### Back, and the way into a room again

The Back button closes Open rooms and TV mode and the music goes on. It also closes
**Video only** where the browser has no full screen of its own, and Back from another
page such as Games opens the view its address names. Back from a room
that was entered on the start page leads there, and Forward opens the room again.
Theater mode is not part of the history. The start page lists up to five rooms this
browser was in, each with a button that removes it. The list stays on the
device, no server is asked before a press, and a room that has ended leaves it.

### The code on a TV

The QR code in TV mode is its own kind of link: `?room=CODE&remote=1`. It opens the
same public room as a remote control, with the queue, search, votes and reactions,
and a host can also pause, play and skip. No YouTube player is loaded, because the
guest already sees the video on the TV. **Watch here too** starts it on that device
and removes the flag from the address, so a reload or a copied address is an
ordinary room link. The flag is never stored. **Invite friends**, also on a remote,
always gives the ordinary link, which starts the player as described above.

A song waits a moment for the slowest device that says how late it starts. A remote
plays nothing, so it says zero and never delays a start. When the guest presses
**Watch here too**, the room stream is opened again with the device's own value, or
none, before the player starts.

### TV mode

On a TV, open `/tv`: one large field takes the room code and opens the room in TV mode.
The invitation in a room shows that address. The page checks that the room exists first, and
a pasted invitation link works as well as its code. It has no key handling of its own, because
no TV browser has been seen to send its arrow keys to a page.

TV mode fills the whole screen with the video, a guest QR code and the next
songs. Everything on it is a share of the screen's height, so it reads the same
from the sofa at 720p, 1080p, QHD and 4K, and nothing lies on the video.
Concerts use the same layout. **Video only** fills the screen with just the
video, and leaving it returns to TV mode. After Escape, or when opening a link
with `tv=1`, choose **Full screen**: browsers only allow it after a click. A
browser that refuses full screen still shows the TV layout.

## Persistence and updates

Room state uses the existing JSON records and backward-compatible defaults for optional fields. Core and the website share queue rules, moderation, voting and undo behavior. Update both services together when changing these commands. Back up production data and follow [operations](../services/core/PUBLIC_RELEASE.md) before an update.

## Verification

`npm run check:all` covers isolated room scheduling, radio races, revisions, permissions, moderation, invitations, ownership transfer and storage behavior. Chromium fixtures cover local player startup, autoplay recovery and queue interaction. Tests use synthetic providers and a simulated video player; they do not guarantee third-party availability or perfect synchronization between real viewers.
