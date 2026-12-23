import { playerAction } from './player-compatibility.ts';
import {
  Client,
  GatewayIntentBits,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  ActivityType,
  ChannelType,
  type Interaction,
  type AutocompleteInteraction,
  type VoiceState,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
  type MessageContextMenuCommandInteraction,
  type ModalMessageModalSubmitInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type VoiceBasedChannel,
  type Guild,
} from 'discord.js';
import {
  joinVoiceChannel,
  entersState,
  VoiceConnectionDisconnectReason,
  VoiceConnectionStatus,
  type DiscordGatewayAdapterCreator,
  type VoiceConnection,
} from '@discordjs/voice';
import { readFile } from 'node:fs/promises';
import {
  PlayerMessage,
  playerEmbed,
  playerComponents,
  playerMoreComponents,
  savedMomentComponents,
  LONG_SET_SECONDS,
  formatTime,
  queueView,
  listEmbed,
  helpEmbed,
  actionReply,
  plain,
  cut,
} from './player-message.ts';
import { youtubeId } from './providers.ts';
import { Engine } from './engine.ts';
import { Metrics } from './metrics.ts';
import { Commands } from './commands.ts';
import { DiscordSink } from './audio.ts';
import { onYouTube, UserError, type Track, type SavedQueue } from './types.ts';
import { concertLink } from './concert-links.ts';
import { VoiceStatus, statusLine } from './voice-status.ts';
import { DiscordQuiz, isQuizButton } from './discord-quiz.ts';
import { addForm, jumpForm, readAddForm, readJumpForm } from './player-forms.ts';
import { MUSIC_LINES, messageMusic, musicLines } from './music-links.ts';
import { counters } from './counters.ts';
import { suggestSets } from './festival-sets.ts';
import { startTime } from './places.ts';
function adminLink(site: string, guildId?: string) {
  try {
    const url = new URL('/admin', site);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    if (guildId && /^\d{14,22}$/.test(guildId)) url.searchParams.set('guildId', guildId);
    return url.href;
  } catch {
    return '';
  }
}
/** Discord's gateway was offline when the library asked to rejoin the channel. */
function adapterUnavailable({ state }: VoiceConnection) {
  return (
    state.status === VoiceConnectionStatus.Disconnected &&
    state.reason === VoiceConnectionDisconnectReason.AdapterUnavailable
  );
}
/**
 * Discord sends two messages for a join, in either order. @discordjs/voice 0.19.2 starts the
 * connection only when the server message comes last, and otherwise waits for ever. Hand it over
 * once more in that case. Remove this when @discordjs/voice 1.0 is stable (discord.js #11581).
 */
function eitherOrder(
  create: DiscordGatewayAdapterCreator,
  waiting: () => boolean,
  onRescue: () => void,
): DiscordGatewayAdapterCreator {
  return (methods) => {
    type Server = Parameters<typeof methods.onVoiceServerUpdate>[0];
    let early: Server | null = null,
      used = false;
    return create({
      ...methods,
      onVoiceServerUpdate(message) {
        methods.onVoiceServerUpdate(message);
        // Once the library has used it, a later join must not go to the old address.
        early = waiting() ? message : null;
      },
      onVoiceStateUpdate(message) {
        methods.onVoiceStateUpdate(message);
        if (!early || used || !message.channel_id || !waiting()) return;
        const server = early;
        early = null;
        used = true;
        methods.onVoiceServerUpdate(server);
        onRescue();
      },
    });
  };
}
const VOICE_REJOIN_MS = 2000;
/** Long enough to switch device or come back after a slip, short enough to free the channel. */
const EMPTY_CHANNEL_MS = 60000;
/** Discord confirms that the bot left within moments. A later report means somebody removed it. */
const OWN_LEAVE_MS = 10000;
/** How long after a gateway outage Discord may still report that it removed the bot. */
const GATEWAY_OUTAGE_MS = 120000;
/** About five minutes, for a router restart or a short provider outage. */
const VOICE_RETURN_DELAYS_MS = [5000, 10000, 15000, 30000, 60000, 60000, 60000, 60000];
/** Discord drops suggestions after three seconds, and the answer needs time to travel. */
const SUGGESTIONS_MS = 2400;
/** Shortest time between two searches for one listener. */
const SEARCH_GAP_MS = 1000;
/** A pause in the typing. Searching for every half word would only waste requests. */
const QUIET_MS = 400;
const OWN_SUGGESTIONS = 5;
/** Names the command and the kind of error. Messages can hold links and song requests. */
function logFailure(action: string, error: unknown) {
  if (error instanceof UserError) return;
  const { name, code } = Object(error) as { name?: string; code?: string | number };
  console.warn(`Discord action ${action} failed: ${name ?? 'unknown'} ${code ?? ''}`.trim());
}
const refusal = (error: unknown) =>
  error instanceof UserError ? error.message : 'The action could not be completed. Try again.';
/** These answer the one who pressed. Every other button on the player answers on the card. */
const PRIVATE_BUTTONS = new Set(['queue', 'favorite', 'more']);
/** A fast press gives one new card. A slower one, such as finding a song, first shows that it works. */
const SLOW_PRESS_MS = 1000;
/** How long a private answer waits for the card. Discord may hold a refused edit back for long. */
const CARD_WAIT_MS = 5000;
/**
 * Draws the card after something was done. That is done whether or not Discord takes the card,
 * so a failure here gives a sentence to add and never an error.
 */
async function drawn(draw: () => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      draw(),
      new Promise((resolve) => (timer = setTimeout(resolve, CARD_WAIT_MS))),
    ]);
    return '';
  } catch (error) {
    logFailure('card', error);
    return error instanceof UserError
      ? error.message
      : 'Done. The player could not be shown right now.';
  } finally {
    clearTimeout(timer);
  }
}
export type RawPacket = {
  t?: string | null;
  d?: {
    guild_id?: string;
    id?: string;
    status?: string | null;
    channels?: { id: string; status?: string | null }[];
  } | null;
};
/** Close to the start, Save means the whole set. */
const FIRST_MOMENT_SECONDS = 60;
/** People press Save after the moment. */
const LATE_PRESS_SECONDS = 10;
/** Taking our line off the voice channel may not keep the bot there. */
const LAST_WORD_MS = 500;
/** Ends a private reply: the card is the answer, unless there is something more to say. */
async function answerOnCard(
  interaction:
    ChatInputCommandInteraction | MessageContextMenuCommandInteraction | ModalSubmitInteraction,
  draw: () => Promise<unknown>,
  more = '',
) {
  const said = [await drawn(draw), more].filter(Boolean).join('\n');
  await (said ? interaction.editReply(said) : interaction.deleteReply()).catch(() => {});
}
/** Adds what was asked for, and gives a sentence about the lines that could not be added. */
async function addLines(
  commands: Commands,
  lines: string[],
  author: string,
  options: Parameters<Commands['add']>[2],
) {
  if (lines.length < 2) return { count: await commands.add(lines[0], author, options), more: '' };
  const { count, failed } = await commands.addMany(lines, author, options);
  if (!failed.length) return { count, more: '' };
  const left = lines.length > MUSIC_LINES ? ` ${MUSIC_LINES} is the most for one time.` : '',
    list = failed
      .slice(0, MUSIC_LINES)
      .map((line) => `\n• \`${cut(line.replaceAll('`', "'"), 120)}\``);
  return {
    count,
    more: `Could not add ${failed.length} of ${lines.length}.${left}${list.join('')}`,
  };
}
/** Without a chosen channel the player goes to one called "musikk", or to where it was asked for. */
function chooseMusicChannel(
  bot: Pick<DiscordBot, 'musicChannelId' | 'engine'>,
  { guild, channel }: Pick<ChatInputCommandInteraction, 'guild' | 'channel'>,
) {
  if (bot.musicChannelId || !guild) return;
  const target =
    guild.channels.cache.find((c) => c.isTextBased() && c.name === 'musikk') ?? channel;
  if (!target?.isTextBased() || !('send' in target)) return;
  bot.musicChannelId = target.id;
  bot.engine.store.cache('music-channel', target.id);
}
export class DiscordBot {
  metrics: Metrics;
  ownsClient: boolean;
  ownsMetrics: boolean;
  roomCode: string;
  stateListener: (() => void) | null = null;
  private failureListener: ((track: Track | null) => void) | null = null;
  private emptyChannel: ReturnType<typeof setTimeout> | null = null;
  private leftAt = -Infinity;
  joining = false;
  private returning: AbortController | null = null;
  private gatewayLostAt = -Infinity;
  private voiceJoin: { channelId: string; task: Promise<void> } | null = null;
  client: Client;
  engine: Engine;
  commands: Commands;
  sink: DiscordSink;
  guildId: string;
  musicChannelId: string;
  site: string;
  connection: VoiceConnection | null = null;
  playerMessage: PlayerMessage;
  voiceStatus: VoiceStatus;
  /** A connection that only waits for its line to be taken off the voice channel. */
  private leaving: { finish: () => void; gone: Promise<void> } | null = null;
  quiz: DiscordQuiz;
  messageTimer: ReturnType<typeof setInterval> | null = null;
  lastActivity = '';
  votes = new Set<string>();
  voteEntry = '';
  talking = new Set<string>();
  idleSince = Date.now();
  autocompleteAt = new Map<string, number>();
  autocompleteLatest = new Map<string, AutocompleteInteraction>();
  testing = false;
  admitVoice: (() => void) | null = null;
  constructor(
    engine: Engine,
    commands: Commands,
    sink: DiscordSink,
    env = process.env,
    sharedClient?: Client,
    sharedMetrics?: Metrics,
  ) {
    this.engine = engine;
    this.commands = commands;
    this.sink = sink;
    this.guildId = env.DISCORD_GUILD_ID ?? '';
    this.musicChannelId = env.MUSIC_TEXT_CHANNEL_ID ?? '';
    this.site = env.PUBLIC_SITE_URL ?? '';
    this.ownsClient = !sharedClient;
    this.ownsMetrics = !sharedMetrics;
    this.metrics = sharedMetrics ?? new Metrics();
    this.roomCode = env.DISCORD_ROOM_CODE ?? 'DISCORD1';
    this.client =
      sharedClient ??
      new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
    engine.ready = this.client.isReady();
    this.playerMessage = new PlayerMessage(this);
    this.voiceStatus = new VoiceStatus(
      {
        put: (channelId, status) =>
          this.client.rest.put(`/channels/${channelId}/voice-status`, { body: { status } }),
        allowed: (channelId) => {
          const guild = this.client.guilds.cache.get(this.guildId),
            me = guild?.members.me,
            channel = guild?.channels.cache.get(channelId);
          return Boolean(
            me && channel?.permissionsFor(me).has(PermissionFlagsBits.SetVoiceChannelStatus),
          );
        },
        ask: () => {
          // Newer than the library, which only knows the older gateway commands.
          const question = { op: 43, d: { guild_id: this.guildId, fields: ['status'] } };
          this.client.guilds.cache.get(this.guildId)?.shard?.send(question);
        },
      },
      engine.store,
    );
    this.quiz = new DiscordQuiz(this);
    commands.disconnect = () => this.disconnect();
    commands.diagnostic = () => this.diagnostic();
    if (this.ownsClient) {
      this.client.on(Events.InteractionCreate, (i) => this.handleInteraction(i));
      this.client.on(Events.ClientReady, () => {
        engine.ready = true;
        engine.changed();
      });
      this.client.on(Events.ShardDisconnect, () => {
        engine.ready = false;
        engine.changed();
      });
      this.client.on(Events.ShardResume, () => {
        engine.ready = true;
        engine.changed();
      });
      this.client.on(Events.ShardReconnecting, () => this.gatewayLost());
      this.client.on(Events.VoiceStateUpdate, (before, after) => this.voiceState(before, after));
      this.client.on(Events.Raw, (packet: RawPacket) => this.rawEvent(packet));
    }
    engine.on(
      'playbackFailure',
      (this.failureListener = (track: Track | null) => {
        // Radio replaces its own picks. A song somebody asked for should not vanish in silence.
        if (track && !track.radio)
          void this.playerMessage.tell(
            `⚠️ Skipped **${plain(track.title, 100)}**, because it could not be played.`,
            'failure',
          );
      }),
    );
    engine.on(
      'state',
      (this.stateListener = () => {
        if (engine.current?.entryId !== this.voteEntry) {
          if (this.votes.size) void this.playerMessage.tell('', 'vote');
          this.votes.clear();
          this.voteEntry = engine.current?.entryId ?? '';
        }
        // Someone started the music again from the website.
        if (this.emptyChannel && !engine.autoPaused) void this.playerMessage.tell('', 'empty');
        this.voiceStatus.show(this.statusLine());
        void this.updateMessage();
      }),
    );
  }
  private statusLine() {
    return this.testing ? null : statusLine(this.engine);
  }
  /** The library does not know these two events yet. */
  rawEvent({ t, d }: RawPacket) {
    if (d?.guild_id !== this.guildId) return;
    if (t === 'VOICE_CHANNEL_STATUS_UPDATE' && d.id) this.voiceStatus.heard(d.id, d.status);
    // A channel without a line may be left out of the answer, and then nothing is in the way.
    if (t === 'CHANNEL_INFO')
      for (const { id, status } of d.channels ?? []) this.voiceStatus.heard(id, status);
  }
  handleInteraction(interaction: Interaction) {
    if (interaction.guildId !== this.guildId) return;
    if (interaction.isAutocomplete()) {
      void this.autocomplete(interaction);
      return;
    }
    if (interaction.isButton() && isQuizButton(interaction.customId)) {
      void this.quiz.press(interaction);
      return;
    }
    if (
      (interaction.isButton() || interaction.isStringSelectMenu()) &&
      playerAction(interaction.customId).startsWith('queue-')
    )
      void this.queueInteraction(interaction);
    else if (interaction.isButton() && ['add', 'jump'].includes(playerAction(interaction.customId)))
      void this.openForm(interaction);
    else if (interaction.isButton() && playerAction(interaction.customId).startsWith('save-whole:'))
      void this.saveWhole(interaction);
    else if (interaction.isChatInputCommand() || interaction.isButton())
      void this.interaction(interaction);
    else if (interaction.isMessageContextMenuCommand()) void this.playMessage(interaction);
    else if (interaction.isModalSubmit() && playerAction(interaction.customId) === 'add')
      void this.addChosen(interaction, () => readAddForm(interaction.fields));
    else if (
      interaction.isModalSubmit() &&
      interaction.isFromMessage() &&
      playerAction(interaction.customId).startsWith('jump:')
    )
      void this.press(interaction);
  }
  /** Discord accepts a form only as the first answer, so whether it is allowed is checked later. */
  private async openForm(interaction: ButtonInteraction) {
    const { current } = this.engine;
    try {
      if (playerAction(interaction.customId) === 'add')
        await interaction.showModal(addForm(this.suggestions(interaction.user.id, '')));
      else if (!current || current.live || !(current.duration > 0))
        await interaction.reply({
          content: 'This track cannot be seeked.',
          flags: MessageFlags.Ephemeral,
        });
      else await interaction.showModal(jumpForm(current, this.moments(interaction.user.id)));
    } catch (error) {
      logFailure('form', error);
    }
  }
  /** What the listener saved in the set that plays now, in the order it is played. */
  private moments(author: string) {
    return this.engine.store
      .favorites(author)
      .filter(({ query }) => youtubeId(query) === this.engine.current?.id)
      .map(({ name, query }) => ({ name, seconds: startTime(query) }))
      .filter(({ seconds }) => seconds > 0)
      .sort((a, b) => a.seconds - b.seconds);
  }
  /** Keeps the song. In a long set it keeps the moment, which `/play` later starts at. */
  private saveCurrent(author: string) {
    const { current, store } = this.engine;
    if (!current) throw new UserError('No track is playing.');
    const plainLink = 'https://www.youtube.com/watch?v=' + current.id,
      { position } = this.engine.snapshot();
    if (
      !onYouTube(current) ||
      current.live ||
      !(current.duration >= LONG_SET_SECONDS) ||
      position < FIRST_MOMENT_SECONDS
    ) {
      store.favorite(author, current.title, current.url ?? plainLink);
      return { content: '⭐ Saved to your favorites. See them with `/favorites list`.' };
    }
    const seconds = Math.floor(position - LATE_PRESS_SECONDS),
      time = formatTime(seconds);
    // The time comes first, since a long title is cut.
    store.favorite(author, cut(`${time} · ${current.title}`, 80), `${plainLink}&t=${seconds}s`);
    return {
      content: `⭐ Saved this set at ${time}. Choose it in \`/play\` or \`/favorites use\` to start there.`,
      components: savedMomentComponents(current.id, seconds),
    };
  }
  private async saveWhole(interaction: ButtonInteraction) {
    const { store } = this.engine,
      author = interaction.user.id,
      [, id, seconds] = playerAction(interaction.customId).split(':'),
      link = 'https://www.youtube.com/watch?v=' + id;
    try {
      const moment = store.favorites(author).find(({ query }) => query === `${link}&t=${seconds}s`);
      if (moment)
        store.transaction(() => {
          store.removeFavorite(author, moment.name);
          store.favorite(author, moment.name.replace(/^[\d:]+ · /, ''), link);
        });
      await interaction.update({
        content: moment
          ? '⭐ Saved the whole set to your favorites.'
          : 'That moment is no longer saved.',
        components: [],
      });
    } catch (error) {
      logFailure('save-whole', error);
      // An own answer leaves the button there for another try.
      await interaction
        .reply({ content: refusal(error), flags: MessageFlags.Ephemeral })
        .catch(() => {});
    }
  }
  /** "Play this" and "Play this next" on a message. The bot reads no message without that choice. */
  async playMessage(interaction: MessageContextMenuCommandInteraction) {
    await this.addChosen(interaction, () => {
      const { targetMessage: message } = interaction,
        // A forwarded message has its words and previews in a copy of the original.
        sources = [message, ...message.messageSnapshots.values()];
      return {
        lines: messageMusic(
          sources.map(({ content }) => content).join('\n'),
          sources.flatMap(({ embeds }) => embeds.map(({ url }) => url)),
        ),
        options: { next: interaction.commandName === 'Play this next' },
      };
    });
  }
  private async addChosen(
    interaction: MessageContextMenuCommandInteraction | ModalSubmitInteraction,
    read: () => { lines: string[]; options: Parameters<Commands['add']>[2] },
  ) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const { lines, options } = read();
      await this.sameVoice(interaction, { join: true });
      chooseMusicChannel(this, interaction);
      const { count, more } = await addLines(this.commands, lines, interaction.user.id, options);
      await answerOnCard(interaction, () => this.playerMessage.confirmQueue(count, false), more);
    } catch (error) {
      logFailure('add', error);
      await interaction.editReply(refusal(error)).catch(() => {});
    }
  }
  /** Turns the page, or removes or moves a song in the private queue view, in place. */
  async queueInteraction(interaction: ButtonInteraction | StringSelectMenuInteraction) {
    const [action, page, size] = playerAction(interaction.customId).split(':');
    let shown = Number(page);
    try {
      await interaction.deferUpdate();
      if (['queue-remove', 'queue-next'].includes(action) && interaction.isStringSelectMenu()) {
        await this.sameVoice(interaction);
        // Songs move while someone reads the list, so the choice names a song, not a place.
        const place = this.engine.queue.findIndex((t) => t.entryId === interaction.values[0]);
        if (place < 0) throw new UserError('That song is no longer in the queue.');
        await this.commands.execute(
          action === 'queue-next'
            ? { action: 'move', from: place + 1, to: 1 }
            : { action: 'remove', index: place },
          'discord',
          interaction.user.id,
        );
        // Show the song at its new place.
        if (action === 'queue-next') shown = 1;
      }
      await interaction.editReply(queueView(this, shown, Number(size)));
    } catch (error) {
      logFailure(action, error);
      // Redraw first: a refused choice usually means the list is out of date.
      await interaction.editReply(queueView(this, Number(page), Number(size))).catch(() => {});
      await interaction
        .followUp({
          content: refusal(error),
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
    }
  }
  /** The listener's favorites and recent songs with every typed word in their name. */
  private suggestions(author: string, query: string) {
    const words = query.toLocaleLowerCase().split(/\s+/),
      matches = (value: string, name: string) => {
        const text = name.toLocaleLowerCase();
        return value.trim() && value.length <= 100 && words.every((word) => text.includes(word));
      },
      choices = new Map<string, string>();
    const favorites = this.engine.store.favorites(author).filter((f) => matches(f.query, f.name)),
      isMoment = ({ query }: { query: string }) => startTime(query) > 0;
    // Leave room for recent songs below a long list of favorites. The name of a moment starts
    // with its time, so by name alone a few long sets would push every song out.
    for (const f of [
      ...favorites.filter((f) => !isMoment(f)).slice(0, 10),
      ...favorites.filter(isMoment).slice(0, 5),
    ])
      choices.set(f.query, '⭐ ' + f.name);
    const videos = new Set([...choices.keys()].map(youtubeId));
    // A long set that was left goes first, with a link to where it stopped.
    const left = new Map<string, string>();
    const { current, queue } = this.engine;
    for (const { id, artist, title, position } of this.engine.places.list()) {
      // Behind a song that plays, it is only waiting its turn.
      if (current && [current, ...queue].some((track) => track.id === id)) continue;
      const link = `https://www.youtube.com/watch?v=${id}&t=${position}s`,
        name = `${artist} · ${title}`;
      if (left.size < 3 && matches(link, 'continue ' + name))
        left.set(link, `▶ Continue at ${formatTime(position)} · ${name}`);
    }
    for (const { video } of this.engine.store.history(50)) {
      const link = video.url ?? 'https://www.youtube.com/watch?v=' + video.id,
        name = video.artist + ' · ' + video.title;
      if (videos.has(video.id) || !matches(link, name)) continue;
      videos.add(video.id);
      choices.set(link, name);
    }
    // Discord refuses a menu with the same choice twice.
    return [...new Map([...left, ...choices])]
      .slice(0, 25)
      .map(([value, name]) => ({ name: cut(name, 100), value }));
  }
  async autocomplete(interaction: AutocompleteInteraction) {
    try {
      const focused = interaction.options.getFocused(true),
        query = String(focused.value).trim();
      if (interaction.commandName === 'favorites' && focused.name === 'name') {
        const matching = this.engine.store
          .favorites(interaction.user.id)
          .filter((f) => f.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
          .slice(0, 25)
          .map((f) => ({ name: f.name, value: f.name }));
        await interaction.respond(matching);
        return;
      }
      if (
        !['play', 'play-next', 'play-advanced'].includes(interaction.commandName) ||
        focused.name !== 'query'
      ) {
        await interaction.respond([]);
        return;
      }
      const own = this.suggestions(interaction.user.id, query);
      // A pasted link, or a list, is already the answer.
      if (query.length < 3 || /^https?:\/\/|[\r\n]/i.test(query)) {
        await interaction.respond(own);
        return;
      }
      const choices = own.slice(0, OWN_SUGGESTIONS),
        // A set that can be continued can also be chosen from its beginning.
        known = new Set(
          choices
            .filter((choice) => !startTime(choice.value))
            .map((choice) => youtubeId(choice.value)),
        ),
        found = await this.searchWhileTyping(interaction, query).catch(() => []),
        tracks = (found ?? []).map((t) => ({ id: t.id, name: t.artist + ' · ' + t.title })),
        // Nobody sees the answer to a text they have already changed.
        festival = suggestSets(found ? query : '');
      // Whoever names a festival or asks for a set gets sets first. Otherwise songs come first.
      for (const { id, name } of festival.wanted
        ? [...festival.sets, ...tracks]
        : [...tracks, ...festival.sets.slice(0, 3)]) {
        if (known.has(id)) continue;
        known.add(id);
        choices.push({ name: cut(name, 100), value: 'https://www.youtube.com/watch?v=' + id });
      }
      await interaction.respond(choices);
    } catch {
      if (!interaction.responded) await interaction.respond([]).catch(() => {});
    }
  }
  /** Searches at most once a second, for the text the listener stopped at, not for the others. */
  private async searchWhileTyping(
    interaction: AutocompleteInteraction,
    query: string,
  ): Promise<Pick<Track, 'id' | 'title' | 'artist'>[] | undefined> {
    const author = interaction.user.id,
      started = Date.now(),
      last = this.autocompleteAt.get(author) ?? 0,
      // The clock can be set back, which must not make anyone wait longer.
      wait = Math.max(QUIET_MS, Math.min(SEARCH_GAP_MS, last + SEARCH_GAP_MS - started));
    let timeout: ReturnType<typeof setTimeout> | undefined;
    this.autocompleteLatest.set(author, interaction);
    try {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (this.autocompleteLatest.get(author) !== interaction) return;
      const now = Date.now();
      if (this.autocompleteAt.size > 1000) this.autocompleteAt.clear();
      this.autocompleteAt.set(author, now);
      return await Promise.race([
        this.engine.providers.suggest(query),
        new Promise<never[]>((resolve) => {
          timeout = setTimeout(() => resolve([]), SUGGESTIONS_MS - (now - started));
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      if (this.autocompleteLatest.get(author) === interaction)
        this.autocompleteLatest.delete(author);
    }
  }
  gatewayLost() {
    this.gatewayLostAt = performance.now();
  }
  voiceState(before: VoiceState, after: VoiceState) {
    if (after.guild.id !== this.guildId) return;
    if (after.id === this.client.user?.id && !after.channelId) {
      // Our own goodbye to the old channel can arrive while the bot joins the next one.
      const own = this.voiceJoin && performance.now() - this.leftAt < OWN_LEAVE_MS;
      this.leftAt = -Infinity;
      if (own) return;
    }
    if (!this.connection) return;
    const channelId = this.connection.joinConfig.channelId;
    if (after.id === this.client.user?.id && !after.channelId) {
      // Discord also removes a bot whose network went away, and reports it once the gateway
      // is back. With a working gateway a person removed the bot.
      if (
        this.connection.state.status !== VoiceConnectionStatus.Ready &&
        performance.now() - this.gatewayLostAt < GATEWAY_OUTAGE_MS
      )
        return;
      this.commands.cancelSleep();
      this.disconnect();
      return;
    }
    // Someone moved the bot. A later return or restart belongs in the new channel.
    if (after.id === this.client.user?.id && after.channelId) {
      this.saveChannel(after.channelId);
      if (this.engine.connected && before.channelId !== after.channelId)
        this.voiceStatus?.enter(after.channelId, this.statusLine());
    }
    const channel = channelId ? after.guild.channels.cache.get(channelId) : undefined;
    if (this.testing || !channel?.isVoiceBased()) return;
    if (channel.members.some((m) => !m.user.bot)) this.listenerReturned();
    else if (this.engine.settings.leaveIfNoListeners) this.waitForListener(after.guild);
  }
  /** Where to return after a restart. Nobody asked for it, so a full disk may not end a call. */
  private saveChannel(id: string) {
    this.engine.store.trySave(() => this.engine.store.set('voice-channel', id));
  }
  /** Pauses for an empty channel and leaves only if nobody comes back within a minute. */
  private waitForListener(guild: Guild) {
    if (this.emptyChannel) return;
    this.engine.nobodyListening = true;
    if (this.engine.current && !this.engine.paused) {
      this.engine.pause(true);
      void this.playerMessage.tell(
        'Paused because the voice channel is empty. The music continues if someone returns within a minute.',
        'empty',
        EMPTY_CHANNEL_MS,
      );
    }
    const timer = setTimeout(() => {
      // Discord does not report who came back while its gateway was away, so look again.
      if (this.engine.settings.leaveIfNoListeners && this.alone(guild)) {
        this.commands.cancelSleep();
        this.leaveEmptyChannel();
      } else this.listenerReturned();
    }, EMPTY_CHANNEL_MS);
    timer.unref();
    this.emptyChannel = timer;
  }
  private alone(guild: Guild) {
    const channel = guild.channels.cache.get(this.connection?.joinConfig.channelId ?? '');
    return !channel?.isVoiceBased() || !channel.members.some((m) => !m.user.bot);
  }
  private leaveEmptyChannel() {
    this.engine.setAside();
    this.disconnect();
  }
  private listenerReturned() {
    if (!this.emptyChannel) return;
    this.endEmptyWait();
    // Somebody may have paused for real during the wait, for example on the website.
    if (this.engine.autoPaused && this.engine.current) this.engine.resume();
  }
  private endEmptyWait() {
    this.engine.nobodyListening = false;
    if (!this.emptyChannel) return;
    clearTimeout(this.emptyChannel);
    this.emptyChannel = null;
    void this.playerMessage.tell('', 'empty');
  }
  async start(token: string) {
    if (this.ownsClient) {
      await this.client.login(token);
      if (!this.client.isReady())
        await new Promise<void>((resolve) => this.client.once(Events.ClientReady, () => resolve()));
    }
    const guild = await this.client.guilds.fetch(this.guildId),
      definitions = JSON.parse(
        await readFile(new URL('./afterparty-commands.json', import.meta.url), 'utf8'),
      );
    await guild.commands.set(definitions);
    this.messageTimer = setInterval(() => {
      void this.updateMessage();
      if (this.ownsClient) this.activity();
      if (!this.engine.current && !this.engine.guest && this.engine.connected) {
        if (
          this.engine.settings.secondsToWaitAfterQueueEmpties > 0 &&
          Date.now() - this.idleSince > this.engine.settings.secondsToWaitAfterQueueEmpties * 1000
        ) {
          this.commands.cancelSleep();
          this.disconnect();
        }
      } else this.idleSince = Date.now();
    }, 3000);
    this.commands.restoreSleep();
    await this.restore(guild);
    if (this.engine.current)
      await this.playerMessage
        .update(true, true)
        .catch(() => console.warn('The player message could not be moved.'));
  }
  /** Continues saved playback. True means that joining failed and may be tried again. */
  async restore(guild: Guild): Promise<boolean> {
    const id = this.engine.store.get<string | null>('voice-channel', null),
      recovery = this.engine.store.get<{
        paused: boolean;
      } | null>('recovery', null);
    if (!id || (!this.engine.queue.length && !this.engine.suspended)) return false;
    const channel = await guild.channels.fetch(id).catch(() => null);
    if (!channel?.isVoiceBased() || !channel.members.some((m) => !m.user.bot)) return false;
    try {
      await this.join(channel);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      this.engine.lastError = 'Could not restore the voice connection. Use /play to try again.';
      this.engine.changed();
      return true;
    }
    // A listener can stop the music while the bot is on its way back.
    if (this.returning && !this.engine.suspended && !this.engine.current) {
      this.disconnect();
      return false;
    }
    await this.engine.startNext(recovery?.paused === true);
    return false;
  }
  async diagnostic() {
    if (this.engine.current || this.engine.queue.length || this.engine.connected)
      throw new UserError('The test requires an idle bot with an empty queue.');
    const guild = await this.client.guilds.fetch(this.guildId);
    const channels = await guild.channels.fetch();
    const channel = channels.find(
      (c) =>
        c?.type === ChannelType.GuildVoice &&
        !c.members.some((m) => !m.user.bot) &&
        c
          .permissionsFor(guild.members.me!)
          .has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]),
    );
    if (!channel?.isVoiceBased())
      throw new UserError('No empty voice channel is available for the test.');
    this.testing = true;
    const { settings, cleared } = this.engine;
    try {
      this.engine.setSettings({ radio: false, crossfade: 0 });
      await this.join(channel);
      await this.commands.add('K4DyBUG242c', 'diagnostic');
      const deadline = Date.now() + 45000;
      while (this.engine.snapshot().position < 5 && Date.now() < deadline) {
        if (!this.engine.current && !this.engine.loading)
          throw new UserError(this.engine.lastError || 'The test audio stopped.');
        await new Promise((r) => setTimeout(r, 100));
      }
      const before = this.engine.snapshot();
      if (!before.playing || before.position < 5)
        throw new UserError('Discord did not receive enough audio packets.');
      this.engine.pause();
      const paused = this.engine.snapshot().position;
      await new Promise((r) => setTimeout(r, 300));
      if (Math.abs(this.engine.snapshot().position - paused) > 0.04)
        throw new UserError('The audio clock did not stop when paused.');
      this.engine.resume();
      await new Promise((r) => setTimeout(r, 500));
      if (this.engine.snapshot().position < paused + 0.3)
        throw new UserError('The audio clock did not resume.');
      return JSON.stringify({
        voiceReady: true,
        audioSeconds: before.position,
        pauseClockFrozen: true,
        resumeClockAdvanced: true,
        engine: 'gutta-krutt-core',
      });
    } finally {
      this.engine.stop();
      this.disconnect();
      // The test video must not replace songs somebody stopped by mistake.
      this.engine.cleared = cleared;
      this.engine.setSettings(settings);
      this.testing = false;
    }
  }
  async join(channel: VoiceBasedChannel) {
    if (this.voiceJoin) {
      if (this.voiceJoin.channelId !== channel.id)
        throw new UserError('The bot is already joining another voice channel. Try again.');
      return this.voiceJoin.task;
    }
    if (this.connection?.joinConfig.channelId === channel.id && this.engine.connected) return;
    this.admitVoice?.();
    this.joining = true;
    const task = this.connectVoice(channel).finally(() => {
      if (this.voiceJoin?.task === task) {
        this.voiceJoin = null;
        this.joining = false;
      }
    });
    this.voiceJoin = { channelId: channel.id, task };
    return task;
  }
  async connectVoice(channel: VoiceBasedChannel) {
    if (this.connection?.joinConfig.channelId === channel.id && this.engine.connected) return;
    const me = channel.guild.members.me;
    if (
      !me ||
      !channel.permissionsFor(me).has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])
    )
      throw new UserError('The bot needs permission to connect and speak in this voice channel.');
    const previous = this.connection;
    this.connection = null;
    previous?.destroy();
    this.leaving?.finish();
    const connection: VoiceConnection = joinVoiceChannel({
      guildId: this.guildId,
      channelId: channel.id,
      adapterCreator: eitherOrder(
        channel.guild.voiceAdapterCreator,
        () => connection.state.status === VoiceConnectionStatus.Signalling,
        () => {
          counters.add('voice-join-rescued');
          this.engine.diagnostics.note('voice-join-rescued');
        },
      ),
      selfDeaf: !this.engine.settings.turnDownVolumeWhenPeopleSpeak,
    });
    this.connection = connection;
    this.watchVoiceErrors(connection);
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20000);
    } catch (error) {
      if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
        if (Object(error).name === 'AbortError') counters.add('voice-join-timeout');
        connection.destroy();
      }
      if (this.connection === connection) this.connection = null;
      throw new UserError('Could not connect to the voice channel. Try again.');
    }
    if (this.connection !== connection)
      throw new UserError('The voice connection was interrupted. Try again.');
    this.saveChannel(channel.id);
    this.connection.subscribe(this.sink.player);
    this.engine.channelBitrate = channel.bitrate;
    this.engine.setConnection(true);
    this.voiceStatus?.enter(channel.id, this.statusLine());
    this.watchVoiceRecovery(connection);
    this.connection.receiver.speaking.on('start', (id) => {
      if (id === this.client.user?.id) return;
      this.talking.add(id);
      this.engine.ducking =
        this.engine.settings.turnDownVolumeWhenPeopleSpeak && this.talking.size > 0;
    });
    this.connection.receiver.speaking.on('end', (id) => {
      this.talking.delete(id);
      this.engine.ducking =
        this.engine.settings.turnDownVolumeWhenPeopleSpeak && this.talking.size > 0;
    });
  }
  /** Discord or the network ended the connection. Hold the song and try to come back. */
  private loseVoice() {
    const { current, lent, suspended } = this.engine,
      hold = !this.testing && (Boolean(current) || (lent && suspended));
    if (hold) this.engine.suspend();
    this.disconnect();
    if (hold) void this.returnToVoice();
  }
  private async returnToVoice() {
    const attempt = new AbortController(),
      { signal } = attempt;
    this.returning = attempt;
    for (const delay of VOICE_RETURN_DELAYS_MS) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        timer.unref();
        signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
      });
      // A listener may have brought the bot back, or stopped the held song.
      if (signal.aborted || this.connection || this.voiceJoin || !this.engine.suspended) break;
      if (!this.client.isReady()) continue;
      try {
        const guild = await this.client.guilds.fetch(this.guildId);
        if (signal.aborted) break;
        if (!(await this.restore(guild))) break;
      } catch {
        // The gateway can drop again between the check and the request.
      }
    }
    if (this.returning === attempt) this.returning = null;
  }
  watchVoiceRecovery(connection: VoiceConnection) {
    let deadline: ReturnType<typeof setTimeout> | null = null;
    let rejoin: ReturnType<typeof setTimeout> | null = null;
    let disconnectedAt: number | null = null;
    const clearDeadline = () => {
      if (deadline !== null) clearTimeout(deadline);
      if (rejoin !== null) clearTimeout(rejoin);
      deadline = null;
      rejoin = null;
    };
    // The library asks to rejoin once and gives up when Discord itself is offline.
    const retryRejoin = () => {
      if (rejoin !== null) return;
      rejoin = setTimeout(() => {
        rejoin = null;
        if (this.connection !== connection || !adapterUnavailable(connection)) return;
        if (!this.client.isReady() || !connection.rejoin()) retryRejoin();
      }, VOICE_REJOIN_MS);
      rejoin.unref();
    };
    connection.on('stateChange', (_before, after) => {
      if (after.status === VoiceConnectionStatus.Destroyed) {
        clearDeadline();
        if (this.connection === connection) {
          this.engine.lastError =
            'The Discord voice connection was closed. Use /play to try again.';
          this.engine.diagnostics.note('voice-error');
          this.loseVoice();
        }
        return;
      }
      if (this.connection !== connection) return;
      if (after.status === VoiceConnectionStatus.Ready) {
        clearDeadline();
        if (disconnectedAt !== null) {
          this.engine.diagnostics.note('voice-reconnected', performance.now() - disconnectedAt);
          disconnectedAt = null;
        }
        return;
      }
      if (adapterUnavailable(connection)) retryRejoin();
      // Ordinary WebSocket reconnects go straight from Ready to Signalling.
      // Bound the entire recovery, rather than only waiting to leave Disconnected.
      if (deadline !== null) return;
      disconnectedAt = performance.now();
      this.engine.diagnostics.note('voice-disconnected');
      deadline = setTimeout(() => {
        deadline = null;
        if (
          this.connection !== connection ||
          connection.state.status === VoiceConnectionStatus.Ready ||
          connection.state.status === VoiceConnectionStatus.Destroyed
        )
          return;
        this.engine.lastError =
          'Could not restore the Discord voice connection. Use /play to try again.';
        this.engine.diagnostics.note('voice-error');
        clearDeadline();
        this.loseVoice();
      }, 20000);
      deadline.unref();
    });
  }
  watchVoiceErrors(connection: VoiceConnection) {
    // The library forwards WebSocket errors here, including during startup.
    // Keep its reconnect state machine alive without an unhandled error event.
    connection.on('error', () => {
      if (this.connection !== connection) return;
      this.engine.lastError = 'The Discord voice connection was interrupted. Waiting to reconnect.';
      this.engine.diagnostics.note('voice-error');
      this.engine.changed();
    });
  }
  disconnect() {
    this.endEmptyWait();
    this.returning?.abort();
    this.returning = null;
    const connection = this.connection;
    this.connection = null;
    this.voiceJoin = null;
    this.joining = false;
    if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) {
      const cleared = this.voiceStatus?.leave(
        connection.state.status === VoiceConnectionStatus.Ready,
      );
      if (cleared) this.leaveAfter(connection, cleared);
      else {
        this.leftAt = performance.now();
        connection.destroy();
      }
    } else this.voiceStatus?.leave(false);
    this.talking.clear();
    this.engine.ducking = false;
    this.engine.setConnection(false);
  }
  /** The music is over at once. Only the bot itself stays a moment, to take its line away. */
  private leaveAfter(connection: VoiceConnection, cleared: Promise<void>) {
    this.leaving?.finish();
    let finish = () => {};
    const gone = new Promise<void>((resolve) => {
      const timer = setTimeout(() => finish(), LAST_WORD_MS);
      finish = () => {
        clearTimeout(timer);
        if (this.leaving?.finish === finish) this.leaving = null;
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
          this.leftAt = performance.now();
          connection.destroy();
        }
        resolve();
      };
    });
    this.leaving = { finish, gone };
    void cleared.then(finish);
  }
  async sameVoice(
    interaction: { guild: Guild | null; user: { id: string } },
    { join = false, ending = false } = {},
  ) {
    const member = await interaction.guild!.members.fetch(interaction.user.id),
      channel = member.voice.channel;
    if (!channel) throw new UserError('Join a voice channel first.');
    if (this.connection && channel.id !== this.connection.joinConfig.channelId) {
      if (!this.emptyChannel || !this.alone(interaction.guild!))
        throw new UserError('You must be in the same voice channel as the bot.');
      // Everyone moved on. Nobody is left to protect, so the bot may stop or follow.
      if (ending) return member;
      if (!join)
        throw new UserError(
          'The bot is waiting in an empty voice channel. Use `/play` to bring it to yours.',
        );
      this.leaveEmptyChannel();
    }
    if (join) await this.join(channel);
    else if (!this.connection) {
      if (!this.engine.suspended) throw new UserError('Start playback with /play first.');
      if (channel.id !== this.engine.store.get<string | null>('voice-channel', null))
        throw new UserError('You must be in the same voice channel as the bot.');
      if (!ending)
        throw new UserError(
          'The bot lost its voice connection and is trying to return. Use `/stop` to end playback.',
        );
    }
    return member;
  }
  async manager(interaction: ChatInputCommandInteraction) {
    const member = await interaction.guild!.members.fetch(interaction.user.id);
    if (!member.permissions.has(PermissionFlagsBits.ManageGuild))
      throw new UserError('You need Manage Server permission to change this setting.', 403);
  }
  /** Does what a button on the card says, and returns how the card shows it. */
  private async act(
    id: string,
    interaction: ButtonInteraction | ModalMessageModalSubmitInteraction,
  ): Promise<() => Promise<unknown>> {
    const e = this.engine,
      user = interaction.user.id,
      card = () => this.updateMessage(true);
    if (id === 'continue') {
      await this.sameVoice(interaction, { join: true });
      if (!e.current && e.queue.length)
        await this.commands.execute({ action: 'resume' }, 'discord', user);
      return card;
    }
    if (id === 'restore') {
      if (!e.cleared.length) throw new UserError('There is no stopped queue to bring back.');
      await this.sameVoice(interaction, { join: true });
      await this.commands.execute({ action: 'restore-cleared' }, 'discord', user);
      return card;
    }
    if (id === 'again') {
      const last = e.historyEntries.at(-1);
      if (!last) throw new UserError('There is no song to play again. Use `/play`.');
      await this.sameVoice(interaction, { join: true });
      const count = await this.commands.add(
        last.url ?? 'https://www.youtube.com/watch?v=' + last.id,
        user,
        { concert: last.concert === true },
      );
      return () => this.playerMessage.confirmQueue(count, last.concert === true);
    }
    await this.sameVoice(interaction, { ending: id === 'stop' });
    const step = /^(back|forward)(\d{1,3})$/.exec(id);
    if (step) {
      if (!e.current || e.current.live) throw new UserError('This track cannot be seeked.');
      const by = (step[1] === 'back' ? -1 : 1) * Number(step[2]),
        seconds = Math.max(0, Math.min(e.current.duration - 0.1, e.snapshot().position + by));
      await this.commands.execute({ action: 'seek', seconds }, 'discord', user);
      return card;
    }
    if (id.startsWith('jump:') && interaction.isModalSubmit()) {
      const { current } = e;
      if (!current || 'jump:' + current.entryId !== id)
        throw new UserError('That set is no longer playing.');
      const seconds = parseTime(readJumpForm(interaction.fields));
      await this.commands.execute({ action: 'seek', seconds }, 'discord', user);
      return card;
    }
    const action =
      id === 'pause-resume' ? (e.paused ? 'resume' : 'pause') : id === 'previous' ? 'unskip' : id;
    await this.commands.execute({ action }, 'discord', user);
    return card;
  }
  /** Acts at once and answers on the card. Only a refusal is a message, to the one who pressed. */
  async press(interaction: ButtonInteraction | ModalMessageModalSubmitInteraction) {
    const id = playerAction(interaction.customId),
      release = this.playerMessage.hold(),
      slow = setTimeout(() => {
        release();
        void this.updateMessage(true).catch(() => {});
      }, SLOW_PRESS_MS);
    const work = this.act(id, interaction),
      // Discord waits three seconds for this. The music does not wait for Discord.
      answered = interaction.deferUpdate().catch((error) => logFailure(id, error));
    try {
      const draw = await work;
      clearTimeout(slow);
      release();
      await drawn(draw);
    } catch (error) {
      logFailure(id, error);
      release();
      void this.updateMessage();
      await answered;
      await interaction
        .followUp({ content: refusal(error), flags: MessageFlags.Ephemeral })
        .catch(() => {});
    } finally {
      clearTimeout(slow);
      release();
    }
  }
  async interaction(interaction: ChatInputCommandInteraction | ButtonInteraction) {
    if (interaction.isButton() && !PRIVATE_BUTTONS.has(playerAction(interaction.customId)))
      return this.press(interaction);
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (interaction.isButton()) {
        const id = playerAction(interaction.customId);
        const e = this.engine;
        await this.sameVoice(interaction);
        if (id === 'more') {
          await interaction.editReply({
            content: 'More controls',
            components: playerMoreComponents(this),
          });
          return;
        }
        if (id === 'favorite') {
          await interaction.editReply(this.saveCurrent(interaction.user.id));
          return;
        }
        await interaction.editReply(queueView(this, 1, e.settings.defaultQueuePageSize));
        return;
      }
      const name = interaction.commandName,
        e = this.engine;
      const text = (key: string, required = false) =>
        interaction.options.getString(key, required) ?? '';
      const number = (key: string, fallback: number) =>
        interaction.options.getInteger(key) ?? fallback;
      const boolean = (key: string) => interaction.options.getBoolean(key) ?? false;
      if (['play', 'play-next', 'play-advanced'].includes(name)) {
        if (boolean('split'))
          throw new UserError('Chapter splitting is not supported. Leave split off and try again.');
        await this.sameVoice(interaction, { join: true });
        chooseMusicChannel(this, interaction);
        const lines = musicLines(text('query', true));
        const { count, more } = await addLines(this.commands, lines, interaction.user.id, {
          next:
            name === 'play-next' ||
            boolean('next') ||
            boolean('now') ||
            boolean('immediate') ||
            boolean('skip'),
          immediate: boolean('now') || boolean('skip'),
          shuffle: boolean('shuffle'),
        });
        await answerOnCard(
          interaction,
          async () => {
            await this.playerMessage.confirmQueue(count, false);
            await this.updateMessage(true);
          },
          more,
        );
        return;
      }
      if (name === 'config' || name === 'crossfade') {
        const admin = adminLink(this.site, this.guildId);
        await interaction.editReply(
          'Bot settings are managed in web admin. ' +
            (admin || 'Ask the bot owner to configure the website URL.'),
        );
        return;
      }
      if (name === 'help' || name === 'hjelp') {
        await interaction.editReply({
          embeds: [helpEmbed(adminLink(this.site, this.guildId))],
        });
        return;
      }
      if (name === 'concert' || name === 'konsert') {
        const link = text(name === 'concert' ? 'url' : 'lenke').trim();
        if (link) {
          const id = youtubeId(link);
          if (!id) throw new UserError('Use a valid YouTube URL.');
          await this.sameVoice(interaction, { join: true });
          const start = startTime(link),
            video = start ? `https://www.youtube.com/watch?v=${id}&t=${start}s` : id,
            count = await this.commands.add(video, interaction.user.id, { concert: true });
          await answerOnCard(interaction, async () => {
            await this.playerMessage.confirmQueue(count, true);
            await this.updateMessage(true);
          });
        } else {
          const url = concertLink(this.site, this.guildId);
          await interaction.editReply(
            url
              ? 'Watch the shared concert in Afterparty: ' + url
              : 'Ask the bot owner to configure the website URL.',
          );
        }
        return;
      }
      if (name === 'guess') {
        await this.quiz.command(interaction);
        return;
      }
      if (name === 'favorites') {
        const sub = interaction.options.getSubcommand(),
          favorites = e.store.favorites(interaction.user.id);
        if (sub === 'use' && boolean('split'))
          throw new UserError('Chapter splitting is not supported. Leave split off and try again.');
        if (sub === 'list') {
          await interaction.editReply({
            embeds: [
              listEmbed(
                'Your favorites',
                favorites.map((f) => plain(f.name, 90, false)),
                'No favorites yet. Press **Save** on the player to keep the current song.',
              ),
            ],
          });
          return;
        }
        if (sub === 'create') {
          e.store.favorite(interaction.user.id, text('name', true), text('query', true));
          await interaction.editReply('The favorite was saved.');
          return;
        }
        if (sub === 'remove') {
          e.store.removeFavorite(interaction.user.id, text('name', true));
          await interaction.editReply('The favorite was removed.');
          return;
        }
        const favorite = favorites.find((f) => f.name === text('name', true));
        if (!favorite) throw new UserError('Favorite not found.');
        await this.sameVoice(interaction, { join: true });
        const lines = musicLines(favorite.query);
        const { count, more } = await addLines(this.commands, lines, interaction.user.id, {
          next: boolean('immediate') || boolean('skip'),
          immediate: boolean('skip'),
          shuffle: boolean('shuffle'),
        });
        await answerOnCard(interaction, () => this.playerMessage.confirmQueue(count, false), more);
        return;
      }
      if (name === 'grab') {
        if (!e.current) throw new UserError('No track is playing.');
        await interaction.editReply(
          e.current.url ?? 'https://www.youtube.com/watch?v=' + e.current.id,
        );
        return;
      }
      if (name === 'history') {
        const history = e.store.history(number('count', number('antall', 10)));
        await interaction.editReply({
          embeds: [
            listEmbed(
              'Recently played',
              history.map(
                (h) =>
                  `**${plain(h.video.title, 60)}** · ${plain(h.video.artist, 30)} · <t:${Math.floor(h.at / 1000)}:R>`,
              ),
              'Nothing played yet.',
            ),
          ],
        });
        return;
      }
      if (name === 'queue') {
        const page = number('page', 1),
          size = number('page-size', e.settings.defaultQueuePageSize);
        await interaction.editReply(queueView(this, page, size));
        return;
      }
      if (name === 'now-playing') {
        await this.playerMessage.update(true, true);
        await interaction.deleteReply();
        return;
      }
      const member = await this.sameVoice(interaction, {
        ending: name === 'stop' || name === 'disconnect',
      });
      if (name === 'vote-skip') {
        if (!e.current) throw new UserError('No track is playing.');
        const sub = interaction.options.getSubcommand();
        const listeners = member.voice.channel!.members.filter((m) => !m.user.bot);
        for (const id of this.votes) if (!listeners.has(id)) this.votes.delete(id);
        if (sub === 'vote') this.votes.add(interaction.user.id);
        if (sub === 'undo') this.votes.delete(interaction.user.id);
        const needed = Math.floor(listeners.size / 2) + 1;
        if (this.votes.size >= needed && sub === 'vote') {
          await e.skip();
          this.votes.clear();
          await interaction.editReply('A majority voted to skip to the next track.');
          return;
        }
        if (sub !== 'status')
          void this.playerMessage.tell(
            this.votes.size
              ? `${this.votes.size} of ${needed} votes to skip this song. Add yours with \`/vote-skip vote\`.`
              : '',
            'vote',
          );
        await interaction.editReply(`${this.votes.size}/${needed} votes to skip.`);
        return;
      }
      if (name === 'cleanup') {
        const before = e.queue.length;
        if (interaction.options.getSubcommand() === 'duplicates')
          await this.commands.execute({ action: 'cleanup-duplicates' }, 'discord');
        else {
          const listeners = member.voice.channel!.members;
          e.queue = e.queue.filter(
            (t) => !t.requestedBy || t.requestedBy === 'website' || listeners.has(t.requestedBy),
          );
          e.mixer?.invalidateNext();
          e.persist();
          e.changed();
        }
        const removed = before - e.queue.length;
        await interaction.editReply(
          removed
            ? `Removed ${removed} song${removed === 1 ? '' : 's'} from the queue.`
            : 'Nothing to clean up. The queue is unchanged.',
        );
        return;
      }
      let action = name;
      const input: Record<string, unknown> = { action };
      if (name === 'volume') input.value = number('level', 100);
      if (name === 'skip') input.number = number('number', 1);
      if (name === 'move') {
        input.from = number('from', 1);
        input.to = number('to', 1);
      }
      if (name === 'remove') {
        input.position = number('position', 1);
        input.range = number('range', 1);
      }
      if (['seek', 'fseek'].includes(name)) {
        action = 'seek';
        input.action = action;
        input.seconds =
          parseTime(text('time', true)) + (name === 'fseek' ? e.snapshot().position : 0);
      }
      const game = action === 'stop' && e.lent;
      await this.commands.execute(input, 'discord', interaction.user.id);
      if (game) {
        await interaction.editReply(
          'The game has ended and the music continues. Use `/stop` again to stop it too.',
        );
        return;
      }
      const playing = name === 'skip' && e.current;
      await interaction.editReply(
        actionReply(String(input.action), input) +
          (playing ? ` Now playing **${plain(playing.title, 100)}**.` : ''),
      );
    } catch (error) {
      logFailure(
        interaction.isButton() ? playerAction(interaction.customId) : interaction.commandName,
        error,
      );
      const message = refusal(error);
      if (interaction.deferred || interaction.replied)
        await interaction.editReply(message).catch(() => {});
      else
        await interaction
          .reply({ content: message, flags: MessageFlags.Ephemeral })
          .catch(() => {});
    }
  }
  embed() {
    return playerEmbed(this);
  }
  components() {
    return playerComponents(this);
  }
  updateMessage(force = false) {
    return this.playerMessage.update(force);
  }
  activity() {
    const s = this.engine.snapshot();
    const text = s.current
      ? `${formatTime(Math.floor(s.position / 15) * 15)} · ${s.current.title}`.slice(0, 120)
      : 'Afterparty';
    if (text !== this.lastActivity) {
      this.client.user?.setActivity(text, { type: ActivityType.Listening });
      this.lastActivity = text;
    }
  }
  privateState() {
    const e = this.engine,
      s = e.snapshot(),
      guild = this.client.guilds.cache.get(this.guildId);
    const song = (t: Track | null) =>
      t
        ? {
            title: t.title,
            artist: t.artist,
            length: t.duration,
            thumbnailUrl: t.image,
            isLive: t.live,
            url: t.url ?? 'https://www.youtube.com/watch?v=' + t.id,
            source: t.source ?? 'youtube',
            requestedBy: t.requestedBy,
          }
        : null;
    return {
      bot: {
        guildCount: guild ? 1 : 0,
        ready: e.ready,
        user: this.client.user?.username ?? 'Afterparty',
      },
      guildId: this.guildId,
      guilds: guild ? [{ id: guild.id, name: guild.name, iconUrl: guild.iconURL() }] : [],
      activity: this.commands.activity,
      performance: this.metrics.snapshot(this.client.ws.ping),
      player: {
        queueRevision: e.revision(),
        connected: e.connected,
        current: song(e.current),
        loopCurrentQueue: e.loopQueue,
        loopCurrentSong: e.loop,
        position: s.position,
        queue: e.queue.map((t, i) => ({ ...song(t), position: i + 1 })),
        status: s.playing ? 'playing' : e.current ? 'paused' : 'idle',
        volume: e.volume,
        bitrate: e.bitrate,
        radioProvider: e.providers.recommendationStatus,
        radioError: e.radioError,
      },
      settings: { ...e.settings, updatedAt: new Date().toISOString() },
      sleepTimerEndsAt: this.commands.sleepUntil,
      snapshots: e.store.get<SavedQueue[]>('snapshots', []).map((q) => ({
        id: q.id,
        name: q.name,
        createdAt: q.createdAt,
        duration: q.tracks.reduce((n: number, t: Track) => n + t.duration, 0),
        songCount: q.tracks.length,
      })),
    };
  }
  async close() {
    if (this.stateListener) this.engine.off('state', this.stateListener);
    if (this.failureListener) this.engine.off('playbackFailure', this.failureListener);
    if (this.ownsMetrics) this.metrics.close();
    if (this.messageTimer) clearInterval(this.messageTimer);
    this.disconnect();
    await this.leaving?.gone;
    if (this.ownsClient) await this.client.destroy();
  }
}
export function parseTime(text: string) {
  if (/^\d+(?::\d{1,2}){0,2}$/.test(text))
    return text.split(':').reduce((n, v) => n * 60 + Number(v), 0);
  const match = text.match(/^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?$/);
  if (match && match.slice(1).some(Boolean))
    return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  throw new UserError('Use seconds or minutes:seconds.');
}
