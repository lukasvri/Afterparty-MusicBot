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
  type Message,
  type SendableChannels,
  type TextBasedChannel,
} from 'discord.js';
import { DiscordSink, encodeOpus, Mixer, type BufferedTrack } from './audio.ts';
import type { DiscordBot } from './discord.ts';
import { brand, plain } from './player-message.ts';
import { UserError } from './types.ts';
import { QUIZ_PACKS, QUIZ_ROUNDS, quizSongs, VoiceQuiz, type QuizSound } from './voice-quiz.ts';

/** Not the prefix of the player buttons: the player message must never adopt a quiz card. */
const PREFIX = 'afterparty-guess:';
const HEARD_MS = 10000;
const PLACES = ['🥇', '🥈', '🥉'];
const SHOWN_PLAYERS = 10;
export const isQuizButton = (id: string) => id.startsWith(PREFIX);

/** Guess the Song in a voice channel: the command, the card with its buttons, and the sound. */
export class DiscordQuiz {
  private readonly bot: DiscordBot;
  private game: VoiceQuiz | null = null;
  private starting = false;
  private message: Message | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  timing = { answerMs: 20000, revealMs: 7000 };
  makeSink = () => new DiscordSink();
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
      interaction.options.getString('songs') ?? QUIZ_PACKS[0].id,
      interaction.options.getInteger('rounds') ?? QUIZ_ROUNDS.usual,
    );
    await interaction.deleteReply();
  }
  private async start(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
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
      const songs = quizSongs(pack, engine.providers),
        channel = this.writable(interaction.channel);
      await bot.sameVoice(interaction, { join: true });
      const game: VoiceQuiz = new VoiceQuiz(
        pack,
        rounds,
        songs,
        {
          prepare: (track, offset, signal) => engine.prepare(track, offset, signal),
          play: (song, offset) => this.play(game, song, offset),
          listeners: () => this.listeners(),
          show: () => this.show(game),
          over: () => this.over(game),
        },
        engine.store,
        this.timing,
      );
      const message = await channel.send(this.card(game));
      if (!engine.connected) {
        await message.delete().catch(() => {});
        throw new UserError('The bot left the voice channel before the game started.');
      }
      this.message = message;
      this.game = game;
      engine.guest = game;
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
  private sink: DiscordSink | null = null;
  private play(game: VoiceQuiz, song: BufferedTrack, offset: number): QuizSound {
    const { engine, connection } = this.bot;
    if (!engine.lent) {
      // The music played on while the first song was found.
      engine.lend(game);
      this.sink = this.makeSink();
      connection?.subscribe(this.sink.player);
    }
    const sink = this.sink!;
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
  private over(game: VoiceQuiz) {
    this.sink = null;
    this.bot.connection?.subscribe(this.bot.sink.player);
    this.bot.engine.takeBack(game);
  }
  /** One edit at a time, always with the newest state. */
  private show(game: VoiceQuiz) {
    const job = this.tail.then(async () => {
      if (this.game !== game || !this.message) return;
      try {
        await this.message.edit(this.card(game));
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
        await this.start(interaction, rest[0], Number(rest[1]));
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
      // The answer of the round is shown by a later edit, which must not be overtaken.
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
      end = row(button('end:' + game.id, 'End game', ButtonStyle.Danger)),
      heading = `Round ${game.round} of ${game.rounds}`;
    let components: ActionRowBuilder<ButtonBuilder>[];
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
