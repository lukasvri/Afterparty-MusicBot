import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type Message,
  type SendableChannels,
  type TextBasedChannel,
  type VoiceBasedChannel,
} from 'discord.js';
import { encodeOpus, Mixer, type BufferedTrack } from './audio.ts';
import type { DiscordBot } from './discord.ts';
import { brand, plain } from './player-message.ts';
import type { VoiceQuizGame } from './quiz-view.ts';
import { UserError } from './types.ts';
import { QUIZ_PACKS, QUIZ_ROUNDS, quizSongs, VoiceQuiz, type QuizSound } from './voice-quiz.ts';

/** Not the prefix of the player buttons: the player message must never adopt a quiz card. */
const PREFIX = 'afterparty-guess:';
const HEARD_MS = 10000;
/** The website shows the final scores this long. */
const SCORES_MS = 600000;
const PLACES = ['🥇', '🥈', '🥉'];
const SHOWN_PLAYERS = 10;
export const isQuizButton = (id: string) => id.startsWith(PREFIX);

/** Guess the Song in a voice channel: the command, the card with its buttons, and the sound. */
export class DiscordQuiz {
  private readonly bot: DiscordBot;
  private game: VoiceQuiz | null = null;
  private starting = false;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly watchers = new Set<() => void>();
  /** Goes up with every change that people can see. */
  version = 0;
  timing = { answerMs: 20000, revealMs: 7000 };
  private soon: NodeJS.Timeout | undefined;
  private readonly cards = new WeakMap<VoiceQuiz, Message>();
  /** Games with an edit that has not started yet. */
  private readonly unsent = new Map<VoiceQuiz, object>();
  /** The voice channel of the last game, and when that game ended. */
  private place = '';
  private endedAt = 0;
  constructor(bot: DiscordBot) {
    this.bot = bot;
  }
  get running() {
    return this.game !== null && !this.game.end;
  }
  /** The title that is being guessed. Never send it to anyone before the answer. */
  get playing() {
    const game = this.game;
    return game && game.right >= 0 ? game.choices[game.right].split(' · ')[0] : null;
  }
  stop() {
    this.game?.finish();
  }
  async command(interaction: ChatInputCommandInteraction) {
    if (interaction.options.getSubcommand() === 'stop') {
      await this.bot.sameVoice(interaction, { ending: true });
      if (!this.running) throw new UserError('No game is running.');
      this.stop();
      await interaction.editReply('The game has ended.');
      return;
    }
    await this.start(
      interaction,
      this.writable(interaction.channel),
      interaction.options.getString('songs') ?? QUIZ_PACKS[0].id,
      interaction.options.getInteger('rounds') ?? QUIZ_ROUNDS.usual,
    );
    await interaction.deleteReply();
  }
  private async start(
    person: { guild: Guild | null; user: { id: string } },
    channel: SendableChannels | null,
    pack: string,
    rounds: number,
  ) {
    const { bot } = this,
      { engine } = bot;
    if (this.starting || this.running)
      throw new UserError('A game is already running. Join in with the buttons.');
    if (!Number.isInteger(rounds) || rounds < QUIZ_ROUNDS.min || rounds > QUIZ_ROUNDS.max)
      throw new UserError(`Choose from ${QUIZ_ROUNDS.min} to ${QUIZ_ROUNDS.max} rounds.`);
    this.starting = true;
    try {
      const songs = quizSongs(pack, engine.providers);
      await bot.sameVoice(person, { join: true });
      // The bot was on its way back to interrupted music, and this has brought it back.
      engine.continueHeld();
      const game: VoiceQuiz = new VoiceQuiz(
        pack,
        rounds,
        songs,
        {
          prepare: (track, offset, signal) => engine.prepare(track, offset, signal),
          play: (song, offset) => this.play(game, song, offset),
          listeners: () => this.listeners(),
          show: () => this.show(game),
          over: () => engine.takeBack(game),
        },
        engine.store,
        this.timing,
      );
      const message = channel ? await channel.send(this.card(game)) : null;
      if (!engine.connected) {
        await message?.delete().catch(() => {});
        throw new UserError('The bot left the voice channel before the game started.');
      }
      if (message) this.cards.set(game, message);
      this.game = game;
      this.place = engine.connected ? (bot.connection?.joinConfig.channelId ?? '') : '';
      engine.guest = game;
      this.changed();
      void game.run().catch(() => game.finish('source'));
    } finally {
      this.starting = false;
    }
  }
  private writable(channel: TextBasedChannel | null): SendableChannels {
    const me = this.bot.client.guilds.cache.get(this.bot.guildId)?.members.me;
    if (
      !channel ||
      !('send' in channel) ||
      channel.isDMBased() ||
      !me ||
      !channel
        .permissionsFor(me)
        ?.has([
          PermissionFlagsBits.ViewChannel,
          channel.isThread?.()
            ? PermissionFlagsBits.SendMessagesInThreads
            : PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ])
    )
      throw new UserError('The bot may not write here. Start the game in another text channel.');
    return channel;
  }
  private listeners() {
    const channel = this.bot.client.guilds.cache
      .get(this.bot.guildId)
      ?.channels.cache.get(this.bot.connection?.joinConfig.channelId ?? '');
    return channel?.isVoiceBased()
      ? channel.members.filter((m) => !m.user.bot).map((m) => m.id)
      : [];
  }
  private play(game: VoiceQuiz, song: BufferedTrack, offset: number): QuizSound {
    // The engine ignores what its own player says about sound that it did not start.
    const { engine } = this.bot,
      { sink } = engine;
    // The music played on while the first song was found.
    if (!engine.lent) engine.lend(game);
    let quiet = false,
      stopped = false;
    const mixer = new Mixer({
      first: song,
      initialFrames: song.frames,
      offset,
      bitrate: engine.bitrate,
      volume: () => (quiet ? 0 : engine.level()),
      crossfade: () => 0,
      next: async () => null,
      onSegment: () => {},
    });
    mixer.on('error', () => {});
    sink.play(encodeOpus(mixer, engine.bitrate).stream, randomUUID());
    const heard = (async () => {
      const deadline = performance.now() + HEARD_MS;
      while (!stopped && performance.now() < deadline) {
        if (sink.duration() > 0) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return false;
    })();
    return {
      heard,
      fade: () => {
        quiet = true;
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        sink.stop();
        mixer.destroy();
      },
    };
  }
  private changed() {
    clearTimeout(this.soon);
    this.soon = undefined;
    this.version++;
    for (const wake of [...this.watchers]) wake();
  }
  /** Many answers at once are told to the waiting pages together. */
  private answered() {
    this.soon ??= setTimeout(() => this.changed(), 1000).unref();
  }
  /** Resolves with the next change, or when the time is up or the listener is gone. */
  change(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.watchers.delete(done);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.watchers.add(done);
      signal.addEventListener('abort', done, { once: true });
      if (signal.aborted) done();
    });
  }
  private get guild() {
    return this.bot.client.guilds.cache.get(this.bot.guildId) ?? null;
  }
  /** The voice channel somebody is in on this server. */
  seat(user: string): VoiceBasedChannel | null {
    return this.guild?.voiceStates.cache.get(user)?.channel ?? null;
  }
  /** The bot is in another channel than this one. */
  elsewhere(channel: VoiceBasedChannel) {
    const { connection } = this.bot;
    return connection !== null && connection.joinConfig.channelId !== channel.id;
  }
  /** Where people see the card of a game that was started on the website. */
  private cardChannel(user: string) {
    const channels = this.guild?.channels.cache;
    for (const channel of [channels?.get(this.bot.musicChannelId), this.seat(user)])
      try {
        if (channel?.isTextBased()) return this.writable(channel);
      } catch {
        /* The game works without a card in Discord. */
      }
    return null;
  }
  async startFor(user: string, pack: string, rounds: number) {
    const last = this.game;
    await this.start(
      { guild: this.guild, user: { id: user } },
      this.cardChannel(user),
      pack,
      rounds,
    );
    // The old card must not offer another start.
    if (last) void this.draw(last);
  }
  private current(id: string) {
    const game = this.game;
    if (!game || !this.running || game.id !== id)
      throw new UserError('This game is over. Start a new one.', 409);
    return game;
  }
  async answerFor(user: string, id: string, round: number, choice: number) {
    const game = this.current(id);
    await this.bot.sameVoice({ guild: this.guild, user: { id: user } });
    game.answer(user, round, choice);
    this.answered();
    void this.draw(game);
  }
  async stopFor(user: string, id: string) {
    const game = this.current(id);
    await this.bot.sameVoice({ guild: this.guild, user: { id: user } }, { ending: true });
    game.finish();
  }
  /** The game as one person may see it. The answer is left out until the round is over. */
  view(user: string): VoiceQuizGame | null {
    const game = this.game;
    if (!game || this.seat(user)?.id !== this.place) return null;
    if (game.end && performance.now() - this.endedAt > SCORES_MS) return null;
    const name = (id: string) => this.guild?.members.cache.get(id)?.displayName ?? 'Someone',
      asked = game.phase === 'question' || game.phase === 'answer',
      told = game.phase === 'answer',
      { track } = game,
      mine = asked ? game.answers.get(user) : undefined;
    return {
      id: game.id,
      pack: QUIZ_PACKS.find(({ id }) => id === game.pack)?.name ?? '',
      round: game.round,
      rounds: game.rounds,
      phase: game.phase,
      end: game.end,
      endsAt: game.endsAt,
      answerMs: this.timing.answerMs,
      choices: asked ? game.choices : [],
      right: told ? game.right : null,
      song:
        told && track
          ? {
              name: game.choices[game.right],
              url: track.url ?? 'https://www.youtube.com/watch?v=' + track.id,
              image: track.image,
            }
          : null,
      answered: asked ? [...game.answers.keys()].map(name) : [],
      listeners: this.listeners().length,
      mine: mine
        ? {
            choice: mine.choice,
            points: told ? (mine.choice === game.right ? mine.points : 0) : null,
          }
        : null,
      players: game.ranking().map(({ player, points, right }) => ({
        name: name(player),
        points,
        right,
        me: player === user,
      })),
    };
  }
  private show(game: VoiceQuiz) {
    // The bot can be moved during a game.
    this.place = this.bot.connection?.joinConfig.channelId ?? this.place;
    if (game.end) this.endedAt = performance.now();
    this.changed();
    return this.draw(game);
  }
  /** One edit at a time and at most one waiting, always with the newest state. */
  private draw(game: VoiceQuiz) {
    const message = this.cards.get(game);
    if (!message || this.unsent.has(game)) return this.tail;
    const turn = {};
    this.unsent.set(game, turn);
    const job = this.tail.then(async () => {
      if (this.unsent.get(game) === turn) this.unsent.delete(game);
      try {
        await message.edit(this.card(game));
      } catch (error) {
        const { name, code } = Object(error) as { name?: string; code?: string | number };
        console.warn(`The quiz card could not be shown: ${name ?? 'unknown'} ${code ?? ''}`.trim());
      }
    });
    this.tail = job;
    return job;
  }
  async press(interaction: ButtonInteraction) {
    const [action, ...rest] = interaction.customId.slice(PREFIX.length).split(':');
    try {
      if (action === 'again') {
        await interaction.deferUpdate();
        await this.start(interaction, this.writable(interaction.channel), rest[0], Number(rest[1]));
        await interaction.editReply({ components: [] });
        return;
      }
      const game = this.game;
      if (!game || !this.running || game.id !== (action === 'end' ? rest[0] : action))
        throw new UserError('This game is over. Start a new one with `/guess start`.');
      await this.bot.sameVoice(interaction, { ending: action === 'end' });
      if (action === 'end') {
        await interaction.deferUpdate();
        game.finish();
        return;
      }
      const chosen = game.answer(interaction.user.id, Number(rest[0]), Number(rest[1]));
      this.answered();
      // The answer of the round is shown by a later edit, which must not be overtaken.
      this.unsent.delete(game);
      const update = interaction.update(this.card(game));
      this.tail = Promise.allSettled([this.tail, update]);
      await update;
      await interaction.followUp({
        content: `You chose **${plain(chosen, 100, false)}**.`,
        flags: MessageFlags.Ephemeral,
      });
    } catch (error) {
      if (!(error instanceof UserError)) {
        const { name, code } = Object(error) as { name?: string; code?: string | number };
        console.warn(`A quiz button failed: ${name ?? 'unknown'} ${code ?? ''}`.trim());
      }
      const reply = {
        content:
          error instanceof UserError
            ? error.message
            : 'The action could not be completed. Try again.',
        flags: MessageFlags.Ephemeral as const,
      };
      await (
        interaction.deferred || interaction.replied
          ? interaction.followUp(reply)
          : interaction.reply(reply)
      ).catch(() => {});
    }
  }
  private scoreboard(game: VoiceQuiz, max = SHOWN_PLAYERS) {
    return game
      .ranking()
      .slice(0, max)
      .map(
        ({ player, points, right }, place) =>
          `${PLACES[place] ?? `${place + 1}.`} <@${player}> **${points}** · ${right} right`,
      )
      .join('\n');
  }
  private card(game: VoiceQuiz) {
    const embed = new EmbedBuilder().setAuthor({ name: 'Guess the Song' }),
      button = (id: string, text: string, style = ButtonStyle.Secondary) =>
        new ButtonBuilder()
          .setCustomId(PREFIX + id)
          .setLabel(text)
          .setStyle(style),
      row = (...buttons: ButtonBuilder[]) =>
        new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons),
      { site } = this.bot,
      website = site
        ? [
            new ButtonBuilder()
              .setURL(new URL('/games', site).href)
              .setLabel('Play on the website')
              .setStyle(ButtonStyle.Link),
          ]
        : [],
      end = row(button('end:' + game.id, 'End game', ButtonStyle.Danger), ...website),
      heading = `Round ${game.round} of ${game.rounds}`;
    let components: ActionRowBuilder<ButtonBuilder>[] = [];
    if (game.phase === 'loading') {
      const pack = QUIZ_PACKS.find(({ id }) => id === game.pack)?.name ?? '';
      embed
        .setColor(brand.loading)
        .setTitle('Get ready')
        .setDescription(
          `**${pack}** · ${game.rounds} rounds\nListen in the voice channel and press the right song. The faster you are, the more points you get.\n\nFinding the first song…`,
        );
      components = [end];
    } else if (game.phase === 'question') {
      const players = [...game.answers.keys()],
        listeners = this.listeners();
      embed
        .setColor(brand.red)
        .setTitle(`${heading} · Which song is this?`)
        .setDescription(
          `Time is up <t:${Math.ceil(game.endsAt / 1000)}:R>.` +
            (players.length
              ? `\n${players.length} of ${Math.max(players.length, listeners.length)} answered: ${players
                  .slice(0, SHOWN_PLAYERS)
                  .map((id) => `<@${id}>`)
                  .join(' ')}`
              : ''),
        );
      components = [
        ...game.choices.map((text, i) => row(button(`${game.id}:${game.round}:${i}`, text))),
        end,
      ];
    } else if (game.phase === 'answer') {
      const track = game.track!,
        right = [...game.answers]
          .filter(([, { choice }]) => choice === game.right)
          .sort((a, b) => b[1].points - a[1].points)
          .slice(0, SHOWN_PLAYERS)
          .map(([id, { points }]) => `<@${id}> +${points}`);
      embed
        .setColor(brand.idle)
        .setTitle(`${heading} · ${plain(game.choices[game.right], 200, false)}`)
        .setURL(track.url ?? 'https://www.youtube.com/watch?v=' + track.id)
        .setDescription(
          [
            right.length ? `✅ ${right.join(' · ')}` : 'Nobody got this one.',
            this.scoreboard(game, 5),
          ]
            .filter(Boolean)
            .join('\n\n'),
        );
      components = [
        ...game.choices.map((text, i) =>
          row(
            button(
              `${game.id}:${game.round}:${i}`,
              text,
              i === game.right ? ButtonStyle.Success : ButtonStyle.Secondary,
            ).setDisabled(true),
          ),
        ),
        end,
      ];
    } else {
      const why = {
        finished: '',
        stopped: 'The game was stopped.',
        silent: 'The game stopped because nobody answered for three rounds.',
        source: 'The game stopped because the bot could not get more songs from YouTube right now.',
      }[game.end ?? 'finished'];
      embed
        .setColor(brand.idle)
        .setTitle('Final scores')
        .setDescription(
          [why, this.scoreboard(game) || 'No points this time.'].filter(Boolean).join('\n\n'),
        );
      // Only the newest game can be played again from its card.
      if (game === this.game)
        components = [
          row(button(`again:${game.pack}:${game.rounds}`, 'Play again', ButtonStyle.Primary)),
        ];
    }
    return {
      embeds: [embed],
      components,
      allowedMentions: { parse: [] as never[] },
    };
  }
}
