import { isPlayerButton } from './player-compatibility.ts';
import {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  StringSelectMenuBuilder,
  type Message,
} from 'discord.js';
import { onYouTube, UserError, type PublicState, type Track } from './types.ts';
import type { DiscordBot } from './discord.ts';
import { concertLink } from './concert-links.ts';
import { numericSettingBounds } from './settings.ts';
import { counters } from './counters.ts';
/** Afterparty's black/red identity, shared with the website theme. */
export const brand = { red: 0xff263e, idle: 0x2b2b33, loading: 0x8a1c2a } as const;
const BAR = 18;
/** Bounded timeline: a filled track, a knob and the remaining track. */
export function progressBar(position: number, duration: number) {
  const progress = duration > 0 && Number.isFinite(position) ? position / duration : 0;
  const knob = Math.max(0, Math.min(BAR - 1, Math.floor(BAR * progress)));
  return '━'.repeat(knob) + '●' + '─'.repeat(BAR - 1 - knob);
}
/** Upload noise that says nothing about the song itself. */
const noise =
  /\s*[([](?:official\s*)?(?:music\s*)?(?:video|audio|visuali[sz]er|lyrics?(?:\s*video)?|hd|hq|4k|remastered(?:\s*\d{4})?)[)\]]/gi;
/** Shortens text for Discord without leaving half an emoji at the end. */
export const cut = (text: string, max: number) =>
  text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
/** Bounded single line. Song titles drop upload noise. */
export function tidy(text: string, max: number, song = true) {
  let line = String(text ?? '');
  if (song) line = line.replace(noise, '').replace(/\[.*?\]/g, '');
  line = line.replace(/\s+/g, ' ').trim();
  return line.length > max ? cut(line, max - 1).trimEnd() + '…' : line;
}
/** The same, markdown-safe for embed fields. */
export const plain = (text: string, max = 80, song = true) =>
  tidy(text, max, song).replace(/([\\*_`~|[\]])/g, '\\$1');
const trackUrl = (track: { source?: string; url?: string; id: string }) =>
  !onYouTube(track) ? track.url : track.url || `https://www.youtube.com/watch?v=${track.id}`;
const sourceName = (track: { source?: string }) =>
  track.source === 'soundcloud' ? 'SoundCloud' : track.source === 'audius' ? 'Audius' : 'YouTube';
type QueueEntry = {
  title: string;
  artist?: string;
  duration?: number;
  live?: boolean;
  radio?: boolean;
};
/** From this length on, the player has buttons to move around in a set. */
export const LONG_SET_SECONDS = 15 * 60;
const totalTime = (queue: QueueEntry[]) =>
  queue.reduce((sum, t) => sum + (t.live || !Number.isFinite(t.duration) ? 0 : t.duration!), 0);
function queueSummary(queue: QueueEntry[]) {
  if (!queue.length) return 'Empty';
  const total = totalTime(queue);
  return `${queue.length} track${queue.length === 1 ? '' : 's'}${total ? ` · ${formatTime(total)}` : ''}`;
}
/** True while the audible place moves by itself. Otherwise the card names the exact place. */
const running = (bot: DiscordBot, state: PublicState) =>
  state.playing && !state.buffering && !bot.engine.loading && !bot.engine.waitingForNetwork;
/** When the song is over, as a Unix time in seconds. */
const endOf = (state: PublicState) =>
  Math.round(Date.now() / 1000 + (state.current?.duration ?? 0) - state.position);
/** Discord counts down to `ends` by itself, so the card needs no edit for every second. */
export function playerEmbed(bot: DiscordBot, ends = endOf(bot.engine.snapshot())) {
  const state = bot.engine.snapshot(),
    track = state.current,
    queue: QueueEntry[] = bot.engine.queue ?? [];
  const embed = new EmbedBuilder();
  if (!track && bot.engine.lent)
    return embed
      .setColor(brand.red)
      .setAuthor({ name: 'Afterparty' })
      .setTitle('Guess the Song is playing')
      .setDescription(
        [
          queue.length ? `${queueSummary(queue)} waiting.` : '',
          'The music continues where it stopped when the game is over.',
        ]
          .filter(Boolean)
          .join(' '),
      );
  if (!track && bot.engine.suspended)
    return embed
      .setColor(brand.loading)
      .setAuthor({ name: 'Afterparty' })
      .setTitle('Voice connection lost')
      .setDescription(
        'The music continues where it stopped when the bot is back, or when you use `/play`. Use `/stop` to end it.',
      );
  const last = bot.engine.historyEntries?.at(-1);
  if (!track && bot.engine.radioWaiting && !queue.length)
    return embed
      .setColor(brand.loading)
      .setAuthor({ name: 'Afterparty' })
      .setTitle('Radio is looking for the next song')
      .setDescription(
        [
          last ? `Last song: **${plain(last.title, 100)}**` : '',
          'The music continues by itself when one is ready. You can also add a song with `/play`.',
        ]
          .filter(Boolean)
          .join('\n'),
      );
  if (!track)
    return embed
      .setColor(brand.idle)
      .setAuthor({ name: 'Afterparty' })
      .setTitle('Playback finished')
      .setDescription(
        [
          last ? `Last song: **${plain(last.title, 100)}**` : '',
          bot.engine.lastError ? 'Could not play the latest track.' : '',
          !queue.length && bot.engine.cleared?.length
            ? 'The stopped songs can be brought back until something else plays.'
            : '',
          queue.length
            ? `${queueSummary(queue)} waiting. Press **Continue** or use \`/play\`.`
            : `The queue is empty. Add something with \`/play\`.`,
        ]
          .filter(Boolean)
          .join('\n'),
      );
  const status = bot.engine.waitingForNetwork
    ? 'Waiting for the network'
    : bot.engine.loading
      ? 'Loading'
      : state.buffering
        ? 'Buffering'
        : state.playing
          ? 'Now playing'
          : 'Paused';
  embed
    .setColor(
      bot.engine.loading || state.buffering
        ? brand.loading
        : state.playing
          ? brand.red
          : brand.idle,
    )
    .setAuthor({ name: `${state.playing ? '♪' : '❚❚'}  ${status}` })
    .setTitle(plain(track.title, 200) || 'Untitled track');
  const url = trackUrl(track);
  if (url) embed.setURL(url);
  const requestedBy = bot.engine.current?.requestedBy;
  const who = bot.engine.current?.radio
    ? 'Radio pick'
    : requestedBy && /^\d+$/.test(requestedBy)
      ? `Requested by <@${requestedBy}>`
      : requestedBy === 'website'
        ? 'Added on the website'
        : '';
  const timeline = track.live
    ? '`● LIVE`'
    : running(bot, state) && track.duration > 0
      ? `${progressBar(state.position, track.duration)} \`${formatTime(track.duration)}\` · ends <t:${ends}:t> (<t:${ends}:R>)`
      : `\`${formatTime(state.position)}\` ${progressBar(state.position, track.duration)} \`${formatTime(track.duration)}\``;
  embed.setDescription(
    [track.artist ? `**${plain(track.artist, 100)}**` : '', who, '', timeline]
      .filter((line, i) => line || i === 2)
      .join('\n')
      .trim(),
  );
  const next = queue[0];
  const settings = [
    Number.isFinite(state.volume) ? `Volume ${state.volume}%` : '',
    bot.engine.loop ? 'Loop track' : bot.engine.loopQueue ? 'Loop queue' : '',
  ].filter(Boolean);
  embed.addFields(
    {
      name: 'Up next',
      value: next
        ? (next.radio ? '📻 ' : '') + (plain(next.title, 60) || 'Untitled track')
        : bot.engine.settings?.radio && !track.live
          ? '📻 Radio finds a song'
          : 'Nothing yet. Add with `/play`',
      inline: true,
    },
    { name: 'Queue', value: queueSummary(queue), inline: true },
  );
  if (settings.length)
    embed.addFields({ name: 'Settings', value: settings.join(' · '), inline: true });
  return embed
    .setFooter({ text: `Afterparty · ${sourceName(track)}` })
    .setThumbnail(track.image || null);
}
/** The page that really exists for a requested one, since the queue changes underneath. */
function queuePage(length: number, page: number, size: number) {
  const { min, max } = numericSettingBounds.defaultQueuePageSize,
    pageSize = Math.max(min, Math.min(max, Math.floor(size) || 10)),
    pages = Math.max(1, Math.ceil(length / pageSize));
  return { pageSize, pages, current: Math.max(1, Math.min(pages, Math.floor(page) || 1)) };
}
/** Page buttons and removal for the private queue view. */
export function queueComponents(bot: DiscordBot, page = 1, size = 10) {
  const queue: Track[] = bot.engine.queue ?? [],
    { pageSize, pages, current } = queuePage(queue.length, page, size),
    first = (current - 1) * pageSize,
    songs = queue.slice(first, first + pageSize);
  const rows: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  // Discord allows 25 choices in one menu. Without a voice connection nothing can be removed.
  for (let from = 0; bot.engine.connected && from < songs.length; from += 25)
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`krutt:queue-remove:${current}:${pageSize}:${from}`)
          .setPlaceholder(
            from ? `Remove song ${first + from + 1} or later` : 'Remove a song from the queue',
          )
          .addOptions(
            songs.slice(from, from + 25).map((song, i) => ({
              label: cut(`${first + from + i + 1}. ${song.title}`, 100),
              description: cut(song.artist ?? '', 100) || undefined,
              value: song.entryId,
            })),
          ),
      ),
    );
  // The first song is next already.
  for (let from = 0; bot.engine.connected && queue.length > 1 && from < songs.length; from += 25) {
    const options = songs
      .slice(from, from + 25)
      .map((song, i) => ({ song, place: first + from + i + 1 }))
      .filter(({ place }) => place > 1);
    if (!options.length) continue;
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`krutt:queue-next:${current}:${pageSize}:${from}`)
          .setPlaceholder(from ? `Play song ${options[0].place} or later next` : 'Play a song next')
          .addOptions(
            options.map(({ song, place }) => ({
              label: cut(`${place}. ${song.title}`, 100),
              description: cut(song.artist ?? '', 100) || undefined,
              value: song.entryId,
            })),
          ),
      ),
    );
  }
  if (pages > 1)
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`krutt:queue-page:${current - 1}:${pageSize}`)
          .setLabel('Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(current === 1),
        new ButtonBuilder()
          .setCustomId(`krutt:queue-page:${current + 1}:${pageSize}`)
          .setLabel('Next')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(current === pages),
      ),
    );
  return rows;
}
export const queueView = (bot: DiscordBot, page = 1, size = 10) => ({
  embeds: [queueEmbed(bot, page, size)],
  components: queueComponents(bot, page, size),
});
/** A readable page of the queue for /queue and the Queue button. */
export function queueEmbed(bot: DiscordBot, page = 1, size = 10) {
  const e = bot.engine,
    queue: QueueEntry[] = e.queue ?? [],
    { pageSize, pages, current } = queuePage(queue.length, page, size);
  const embed = new EmbedBuilder().setColor(brand.red).setAuthor({ name: 'Afterparty · Queue' });
  const playing = e.current;
  const lines = queue.slice((current - 1) * pageSize, current * pageSize).map((t, i) => {
    const n = (current - 1) * pageSize + i + 1;
    const time = t.live ? 'live' : Number.isFinite(t.duration) ? formatTime(t.duration!) : '';
    return `\`${String(n).padStart(2, ' ')}\` ${t.radio ? '📻 ' : ''}**${plain(t.title, 55) || 'Untitled track'}**${t.artist ? ` · ${plain(t.artist, 30)}` : ''}${time ? ` \`${time}\`` : ''}`;
  });
  embed.setDescription(
    [
      playing ? `**Now:** ${plain(playing.title, 70)}\n` : '',
      lines.length ? lines.join('\n') : 'The queue is empty. Add something with `/play`.',
    ]
      .join('')
      .slice(0, 4000),
  );
  return embed.setFooter({
    text: `${queueSummary(queue)}${pages > 1 ? ` · Page ${current} of ${pages}` : ''}`,
  });
}
/** Short bulleted list in an embed for history and favorites. */
export function listEmbed(title: string, items: string[], empty: string) {
  return new EmbedBuilder()
    .setColor(brand.red)
    .setAuthor({ name: `Afterparty · ${title}` })
    .setDescription(
      items.length
        ? items
            .map((item, i) => `\`${String(i + 1).padStart(2, ' ')}\` ${item}`)
            .join('\n')
            .slice(0, 4000)
        : empty,
    );
}
export function helpEmbed(admin: string) {
  return new EmbedBuilder()
    .setColor(brand.red)
    .setTitle('Afterparty')
    .setDescription('Play music together in voice. Start with `/play` and a song name or link.')
    .addFields(
      {
        name: 'Play',
        value:
          '`/play` YouTube, Spotify or SoundCloud link or search. Prefix `sc:` to search SoundCloud.\nLeave the field empty to choose from your favorites and recent songs.\nOptions: `next` queues right after this song, `now` plays at once, `shuffle` mixes a playlist.\nPaste several links on separate lines to add them together, or press **Add** on the player.\nRight-click or long-press a message and choose **Apps** and **Play this** to play its links.',
      },
      {
        name: 'Control',
        value:
          '`/pause` `/resume` `/skip` `/stop` `/disconnect`\n`/seek` `/fseek` `/volume` · `/vote-skip` lets listeners decide.',
      },
      {
        name: 'Queue and library',
        value:
          '`/queue` shows the songs. Choose one there to play it next or remove it.\nIn a set of 15 minutes or more, **Save** keeps the moment you are at, and **Jump** goes to any time.\n`/history` `/favorites` · `/now-playing` brings the player back.\n`/cleanup` removes duplicates or songs from people who left.',
      },
      {
        name: 'Concerts',
        value:
          '`/concert url` shares a YouTube concert in Discord and on the website. Ordinary `/play` stays private to Discord.',
      },
      {
        name: 'Guess the Song',
        value:
          '`/guess start` plays songs in the voice channel. Press the right title before the others.\nChoose dance music, hits, Norwegian songs or what this server has played.',
      },
      {
        name: 'Settings',
        value: admin ? `[Open web admin](${admin})` : 'Ask the bot owner for the website URL.',
      },
    );
}
/** Concise confirmation for slash-command player actions. */
export function actionReply(action: string, input: Record<string, unknown>) {
  switch (action) {
    case 'pause':
      return 'Paused.';
    case 'resume':
      return 'Resumed.';
    case 'skip':
      return Number(input.number ?? 1) > 1 ? `Skipped ${input.number} tracks.` : 'Skipped.';
    case 'stop':
      return 'Stopped and cleared the queue.';
    case 'volume':
      return `Volume set to ${input.value}%.`;
    case 'seek':
      return `Jumped to ${formatTime(Number(input.seconds))}.`;
    case 'shuffle':
      return 'Queue shuffled.';
    case 'move':
      return `Moved track ${input.from} to position ${input.to}.`;
    case 'remove':
      return 'Removed from the queue.';
    case 'disconnect':
      return 'Left the voice channel.';
    default:
      return 'Done.';
  }
}
// Afterparty player controls; attribution is retained in THIRD_PARTY_NOTICES.md.
const icons: Record<string, string> = {
  skip: '⏭️',
  stop: '⏹️',
  more: '⚙️',
  previous: '⏮️',
  back60: '⏪',
  forward60: '⏩',
  forward300: '⏩',
  jump: '🎯',
  back10: '⏪',
  forward30: '⏩',
  queue: '📜',
  loop: '🔁',
  shuffle: '🔀',
  favorite: '⭐',
  'save-whole': '⭐',
  again: '🔁',
  continue: '▶️',
  add: '➕',
  restore: '↩️',
};
const control = (id: string, label: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder()
    .setCustomId('krutt:' + id)
    .setLabel(label)
    .setStyle(style)
    .setEmoji(id === 'pause-resume' ? (label === 'Resume' ? '▶️' : '⏸️') : icons[id.split(':')[0]]);
export function playerComponents(bot: DiscordBot) {
  const e = bot.engine;
  const playback = new ActionRowBuilder<ButtonBuilder>().addComponents(
    control('previous', 'Previous').setDisabled(!e.canStepBack),
    control(
      'pause-resume',
      e.paused ? 'Resume' : 'Pause',
      e.paused ? ButtonStyle.Primary : ButtonStyle.Secondary,
    ),
    control('skip', 'Skip', ButtonStyle.Primary),
    control('stop', 'Stop', ButtonStyle.Danger),
  );
  const extras = new ActionRowBuilder<ButtonBuilder>().addComponents(
    control('add', 'Add'),
    control('queue', 'Queue'),
    control('loop', 'Loop', e.loop ? ButtonStyle.Success : ButtonStyle.Secondary),
    control('shuffle', 'Shuffle').setDisabled((e.queue?.length ?? 0) < 2),
    control('favorite', 'Save'),
  );
  const rows = [playback, extras],
    concert = e.current?.concert ? concertLink(bot.site, bot.guildId) : '';
  if (concert)
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Watch video').setURL(concert),
      ),
    );
  const { current } = e;
  if (!current || current.live || !(current.duration >= LONG_SET_SECONDS)) return rows;
  const seek = new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...(
      [
        ['back60', '−1 min'],
        ['forward60', '+1 min'],
        ['forward300', '+5 min'],
        ['jump', 'Jump'],
      ] as const
    ).map(([id, label]) => control(id, label).setDisabled(e.loading)),
  );
  rows.splice(1, 0, seek);
  return rows;
}
/** One way back into the music from the finished card. */
export function finishedComponents(bot: DiscordBot) {
  if (bot.engine.lent) return [];
  const row = (...buttons: ButtonBuilder[]) => [
    new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons, control('add', 'Add')),
  ];
  if (bot.engine.radioWaiting && !bot.engine.queue.length)
    return row(
      ...(bot.engine.historyEntries?.length ? [control('again', 'Play again')] : []),
      control('stop', 'Stop', ButtonStyle.Danger),
    );
  // Only `/play` or the lost voice connection itself can continue what is held.
  if (bot.engine.suspended) return [];
  if (bot.engine.queue.length) return row(control('continue', 'Continue'));
  const cleared = bot.engine.cleared?.length ?? 0;
  if (cleared)
    return row(control('restore', `Bring back ${cleared} song${cleared === 1 ? '' : 's'}`));
  return row(...(bot.engine.historyEntries?.length ? [control('again', 'Play again')] : []));
}
/** Secondary actions are private to the person opening the menu. */
export function playerMoreComponents(bot: DiscordBot) {
  const e = bot.engine,
    seekDisabled = Boolean(!e.current || e.current.live || e.loading);
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      control('back10', '−10 sec').setDisabled(seekDisabled),
      control('forward30', '+30 sec').setDisabled(seekDisabled),
      control('queue', 'Show queue'),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      control('loop', 'Loop', e.loop ? ButtonStyle.Success : ButtonStyle.Secondary),
      control('shuffle', 'Shuffle queue').setDisabled(e.queue.length < 2),
      control('favorite', 'Save favorite'),
    ),
  ];
}
/** Under the private answer to Save, for someone who wanted the set and not the moment. */
export const savedMomentComponents = (id: string, seconds: number) => [
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    control(`save-whole:${id}:${seconds}`, 'Save the whole set instead'),
  ),
];
export function formatTime(seconds: number) {
  const n = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return n >= 3600
    ? `${Math.floor(n / 3600)}:${String(Math.floor((n % 3600) / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
    : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}
const startsIn = (seconds: number | null) => {
  if (seconds === null) return '';
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return ', starts in less than a minute';
  return minutes < 60
    ? `, starts in about ${minutes} min`
    : `, starts in about ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
/** Discord limits the edits of a message older than an hour. The number is not published. */
const OLD_CARD_MS = 55 * 60000;
const TOO_MANY_OLD_EDITS = 30046;
const REPLACE_GAP_MS = 60000;
/** Discord's library waits out a rate limit in silence. The card must not wait with it. */
const EDIT_MS = 10000;
/** The audio clock and the wall clock drift a little. Only a larger step is news. */
const END_DRIFT_SECONDS = 5;
/** Null when Discord has not answered in time. */
async function editInTime<T>(edit: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      edit,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), EDIT_MS);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
/** One ordinary bot message in #musikk. Serial writes prevent duplicate posts. */
export class PlayerMessage {
  private message: Message | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private lastEdit = 0;
  private lastPayload = '';
  private replacedAt = -Infinity;
  private holds = 0;
  private end = { entryId: '', at: 0 };
  private bot: DiscordBot;
  constructor(bot: DiscordBot) {
    this.bot = bot;
  }
  private notice = '';
  private noticeUntil = 0;
  private noticeKind = '';
  /** A short public line above the player. An empty text takes away a line of the same kind. */
  tell(text: string, kind: 'failure' | 'vote' | 'empty', ms = 30000): Promise<unknown> {
    if (!text && this.noticeKind !== kind) return Promise.resolve();
    this.noticeKind = text && kind;
    this.notice = text;
    this.noticeUntil = text ? Date.now() + ms : 0;
    return this.update(true).catch(() => {});
  }
  async confirmQueue(count: number, concert: boolean): Promise<void> {
    const {
      lastAdded: song,
      lastMissing: missing,
      lastUnchecked: unchecked,
      queue,
    } = this.bot.engine;
    // The card already shows a song that starts at once, so only a waiting one has a number.
    const place = song ? queue.findIndex((t) => t.entryId === song.entryId) + 1 : 0;
    this.notice =
      count === 1 && song
        ? `✓ Added **${plain(song.title, 100) || 'Untitled track'}**${place ? ` · number ${place} in the queue${startsIn(this.bot.engine.secondsUntil(song.entryId))}` : ''}.`
        : `✓ Added ${count} ${concert ? 'concert' : 'track'}${count === 1 ? '' : 's'} to the queue.`;
    if (missing)
      this.notice += ` ${missing} ${missing === 1 ? 'song has' : 'songs have'} no matching upload on YouTube.`;
    if (unchecked)
      this.notice += ` ${unchecked} could not be looked up now. Add the list again later to get the rest.`;
    this.noticeUntil = Date.now() + 15000;
    this.noticeKind = '';
    await this.update(true, true);
  }
  /** The end that is shown, kept while the same song simply plays on. */
  private songEnd() {
    const { engine } = this.bot,
      state = engine.snapshot(),
      at = endOf(state),
      entryId = running(this.bot, state) ? (engine.current?.entryId ?? '') : '';
    if (!entryId || this.end.entryId !== entryId || Math.abs(this.end.at - at) > END_DRIFT_SECONDS)
      this.end = { entryId, at };
    return this.end.at;
  }
  /** One card lives across songs, so its age counts and not the song's. */
  private old(message: Message) {
    return Boolean(this.bot.engine.current) && Date.now() - message.createdTimestamp > OLD_CARD_MS;
  }
  /**
   * Leaves the card alone until the returned function is called. A press draws the card itself
   * when it is done, and what the music reports meanwhile would only draw it twice.
   */
  hold() {
    let holding = true;
    this.holds++;
    return () => {
      if (holding) this.holds--;
      holding = false;
    };
  }
  /** Too soon after the last edit, or somebody is about to draw the card anyway. */
  private get resting() {
    return this.holds > 0 || Date.now() - this.lastEdit < 2500;
  }
  update(force = false, bringToBottom = false): Promise<void> {
    const bot = this.bot;
    if (
      !this.message &&
      !bot.engine.current &&
      !bot.engine.queue.length &&
      !bot.engine.store.get('player-message', null)
    )
      return Promise.resolve();
    if (!bot.client.isReady() || (!force && this.resting)) return Promise.resolve();
    const job = this.tail
      .catch(() => {})
      .then(async () => {
        if (!force && this.resting) return;
        const guild = bot.client.guilds.cache.get(bot.guildId);
        const channel =
          guild?.channels.cache.get(bot.musicChannelId) ||
          guild?.channels.cache.find((c) => c.isTextBased() && c.name === 'musikk');
        if (!channel?.isTextBased() || !('send' in channel))
          throw new UserError(
            'The tracks were queued, but the player could not be shown. Check the configured music channel permissions.',
          );
        const own = (m: Message) => m.author.id === bot.client.user?.id && !m.webhookId;
        if (!this.message) {
          const id = bot.engine.store.get<string | null>('player-message', null);
          if (id) {
            const saved = await channel.messages.fetch(id).catch(() => null);
            if (saved && own(saved)) this.message = saved;
          }
          if (!this.message) {
            const recent = await channel.messages.fetch({ limit: 20 });
            this.message =
              recent.find(
                (m) =>
                  own(m) &&
                  m.components.some(
                    (r) =>
                      'components' in r &&
                      r.components.some((c) => 'customId' in c && isPlayerButton(c.customId ?? '')),
                  ),
              ) ?? null;
          }
        }
        if (!this.message && !bot.engine.current && !bot.engine.queue.length) return;
        const payload = {
          content: Date.now() < this.noticeUntil ? this.notice : '',
          embeds: [playerEmbed(bot, this.songEnd())],
          components: bot.engine.current ? playerComponents(bot) : finishedComponents(bot),
          allowedMentions: { parse: [] as never[] },
        };
        const fingerprint = JSON.stringify(payload);
        if (!bringToBottom && this.message && fingerprint === this.lastPayload) return;
        this.lastEdit = Date.now();
        const sendAgain = async (quiet: boolean) => {
          // Publish first: a failed send must leave the working player intact.
          const previous = this.message;
          this.message = await channel.send(
            quiet ? { ...payload, flags: MessageFlags.SuppressNotifications } : payload,
          );
          this.lastPayload = fingerprint;
          if (previous && own(previous))
            await previous.delete().catch(async () => {
              await previous
                .edit({
                  content: 'The player has moved to the latest message.',
                  embeds: [],
                  components: [],
                })
                .catch(() => {});
            });
          bot.engine.store.cache('player-message', this.message.id);
        };
        if (bringToBottom) return sendAgain(false);
        // At most once a minute, also when Discord refuses the new card.
        const replace = () => {
          if (Date.now() - this.replacedAt < REPLACE_GAP_MS) return null;
          this.replacedAt = Date.now();
          counters.add('card-replaced');
          return sendAgain(true);
        };
        if (this.message && this.old(this.message)) {
          const replaced = replace();
          if (replaced) return replaced;
        }
        const refused = async () => {
          counters.add('card-edit-refused');
          await replace();
        };
        if (this.message) {
          try {
            const edited = await editInTime(this.message.edit(payload));
            if (edited === null) return await refused();
            this.message = edited;
          } catch (error) {
            const { code } = Object(error) as { code?: number };
            if (code === TOO_MANY_OLD_EDITS) return refused();
            if (code !== 10008) throw error;
            this.message = null;
          }
        }
        if (!this.message) this.message = await channel.send(payload);
        this.lastPayload = fingerprint;
        bot.engine.store.cache('player-message', this.message.id);
      });
    this.tail = job;
    return force ? job : job.catch(() => {});
  }
}
