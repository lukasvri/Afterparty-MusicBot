<script lang="ts">
  import PublicPage from '#lib/ui/PublicPage.svelte';
</script>

<PublicPage title="Privacy Policy">
  <p class="service-date">Effective: 29 December 2026</p>
  <p>
    This policy describes the hosted Afterparty Discord bot and Afterparty website. The service is
    operated by Discord user <strong>lukasvri</strong>, who handles privacy requests through the
    <a href="/support">contact options on our support page</a>. Independently hosted copies are
    operated separately.
  </p>
  <h2>Information processed and why</h2>
  <ul>
    <li>
      <strong>Discord operation:</strong> server, channel, role, message and user identifiers, server
      names, command inputs and voice connection state are processed to route commands, check permissions,
      maintain the player message and play requested audio. Requester IDs can be saved with queued tracks,
      recovery state, favorites and saved queues.
    </li>
    <li>
      <strong>Music and rooms:</strong> searches, media links, track metadata, playback history, queues,
      settings, room codes, host credentials stored as hashes, chosen display names, requests, votes and
      moderation state support playback and shared rooms.
    </li>
    <li>
      <strong>Optional Discord sign-in:</strong> Discord sign-in requests the <code>identify</code>
      and
      <code>guilds</code> scopes. We process your Discord ID, display name, server list and permissions
      to check which servers you may manage. On the Games page we use your Discord ID to find the voice
      channel you are in on a server with the bot. The Discord access token and identity are stored in
      an encrypted grant for the session. The application does not request your Discord password or email
      through these scopes.
    </li>
    <li>
      <strong>Website security and preferences:</strong> session cookies, random visitor identifiers,
      hashes derived from IP addresses, request counters and operational errors support authentication,
      viewer counts, rate limits and troubleshooting. For live playback the website gives the audio engine
      a keyed hash of your IP address, never the address itself, so that one visitor cannot take the connections
      of all others. The audio engine keeps that hash only in memory. Hosting providers process connection
      information such as IP addresses and request metadata.
    </li>
    <li>
      <strong>Device storage:</strong> your browser can retain language, volume, playback timing, display
      name, visitor ID, room host credentials, saved evening settings and the rooms you opened recently
      (name, code, whether you host and when the room ends) in local storage. These remain until you clear
      the site’s browser data or remove them through the interface.
    </li>
    <li>
      <strong>Copyright requests:</strong> the <a href="/copyright">notice preparation form</a> keeps
      entered details in the current page without submitting or saving them to Afterparty. If you copy
      a notice or open an email draft, your clipboard or email application receives that text. When you
      send a notice to the maintainer, the contact details and claim are used to investigate, respond
      and handle disputes; information necessary to address the claim may be shared with the affected
      content provider.
    </li>
  </ul>
  <p>
    The bot uses server and voice-state events. It does not request Discord’s Message Content,
    Server Members or Presence privileged intents. When someone chooses <strong>Play this</strong> on
    a message, the bot reads that one message to find its music links or song name, and does not keep
    the message. Its audio engine sends music to voice channels; it does not record participants’ conversations.
  </p>
  <h2>Visibility and service providers</h2>
  <p>
    Queues, current tracks and player messages are visible to people with access to the relevant
    Discord channel or shared room. If the bot has the permission for it, the current song is also
    shown under the name of the voice channel, to everyone who can see that channel. Server managers
    can turn this off. Room display names, requests and votes may be visible to other participants.
    During Guess the Song, your name on the server, answers and points are visible to the people in
    the bot’s voice channel and in the channel with the game’s message. Rooms are private by
    default; choosing public visibility lists the room. Shared concert playback and concert history
    can appear on the public website. Ordinary Discord music and private member details are filtered
    from the public concert feed. Reactions in rooms and concerts are shown to everyone listening,
    without a name.
  </p>
  <p>
    Discord processes bot interactions and optional sign-in. The website hosting platform and
    Cloudflare provide website delivery and database infrastructure; the bot’s operator runs the
    audio engine and its local databases. Searches, requested links and playback requests are sent
    to the media or metadata providers needed for that feature, including YouTube/Google, Spotify,
    SoundCloud, Apple Music and Audius. Radio asks ListenBrainz, MusicBrainz, Apple and Deezer about
    artists and songs, never about people. If you connect Spotify in the library, your browser reads
    your playlists, saved albums, liked songs, favorites, recently played songs and the song you are
    playing directly from Spotify, and keeps the access and what it reads only in the open page. The
    names of the songs you choose are sent to us to find them. When you press save or the plus
    beside a song, your browser searches Spotify for the names of those songs and then makes a
    private playlist or changes your Liked Songs. <b>Disconnect</b> ends this in the page, and you
    can remove the access in
    <a href="https://www.spotify.com/account/apps/">your Spotify account</a>. Embedded YouTube
    players and thumbnails make requests from your browser, including the festival pictures on the
    front page. Music rooms load the YouTube player automatically when a video is available,
    including when you join using a room link or add the first song. The code on a TV opens the room
    without the player. Guess the Year on the Games page loads it when a round starts, unless you
    chose to listen on another screen. Your browser may require a further tap to allow sound.
    Display fonts are served by the website. Media providers may process connection data under their
    own policies.
  </p>
  <p>
    We do not sell personal data or use Discord API data for advertising or training AI models. Data
    is used to provide the requested functions, maintain security and handle support. Providers may
    process information in other countries under their own terms and privacy arrangements. See <a
      href="https://discord.com/privacy"
    >
      Discord
    </a>, <a href="https://openai.com/policies/privacy-policy/">the hosting platform</a>,
    <a href="https://www.cloudflare.com/privacypolicy/">Cloudflare</a>,
    <a href="https://policies.google.com/privacy">Google</a>,
    <a href="https://www.spotify.com/legal/privacy-policy/">Spotify</a>,
    <a href="https://soundcloud.com/pages/privacy">SoundCloud</a>,
    <a href="https://www.apple.com/legal/privacy/">Apple</a>,
    <a href="https://audius.co/legal/privacy-policy">Audius</a>
    and <a href="https://metabrainz.org/privacy">MetaBrainz</a>.
  </p>
  <h2>Storage and retention</h2>
  <p>
    Server settings, favorites, saved queues and bot playback history persist in per-server bot
    databases until removed or deleted by the operator. The same databases hold how loud up to 1000
    played songs are, by song and without any person or time. Removing the bot from a server does
    not currently delete those databases automatically. Temporary website rooms expire after 48
    hours. Discord sign-ins and admin sessions expire within eight hours, and login state challenges
    within ten minutes. Expired website records are cleaned during subsequent relevant requests, so
    expiry does not mean immediate physical deletion.
  </p>
  <p>
    The website bridge removes concert history older than 90 days and command records older than one
    day during bridge updates. The bot’s local history and job records do not currently have a fixed
    automatic deletion period. Operational logs and recovery backups can retain copies after live
    records change; there is no single guaranteed retention period across these stores. Ask the
    maintainer about a specific record or deletion from recoverable copies.
  </p>
  <p>
    The copyright form does not create a server-side notice archive. Notices you send through email
    or another private channel remain in that channel and can be retained as needed to resolve the
    claim, related disputes and applicable legal obligations. No fixed retention period is promised
    for those correspondence records; contact the maintainer with a deletion or access request.
  </p>
  <h2>Your choices and rights</h2>
  <p>
    You can remove your favorites and room content using the available controls, sign out of admin,
    clear site data in your browser, and revoke Discord authorization in Discord’s Authorized Apps
    settings. Server administrators can uninstall the bot. These steps do not by themselves erase
    every stored record.
  </p>
  <p>
    To request access, correction, export or deletion of information associated with you or your
    server, contact <strong>lukasvri</strong> through <a href="/support">Support</a>. Specify the
    affected feature and provide identifiers privately only when needed to locate the records. We
    may ask you to demonstrate control of the relevant account or server before disclosing or
    deleting data. Do not send passwords, bot tokens or identity documents. We will respond as
    required by applicable data protection law. Depending on your location, you may also have rights
    to object, restrict processing and complain to a data protection authority.
  </p>
  <p>
    We process information needed to provide features you request and use operational information to
    protect and maintain the service. Where applicable, these purposes rely on performance of the
    service agreement and legitimate interests in security and reliability. Where a third-party
    feature requires consent, its provider handles that choice. You can contact us with questions or
    objections.
  </p>
  <h2>Policy changes</h2>
  <p>
    Updates appear here with a revised effective date. Material changes will also be announced
    through the website’s patch notes.
  </p>
</PublicPage>
