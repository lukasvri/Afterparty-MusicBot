import {
  ModalBuilder,
  RadioGroupBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ModalSubmitFields,
} from 'discord.js';
import { musicLines } from './music-links.ts';
import { cut, formatTime } from './player-message.ts';
import { UserError, type Track } from './types.ts';

type Choice = { name: string; value: string };

/** The Add button. A form has no suggestions while typing, so it offers the listener's own music. */
export function addForm(own: Choice[]) {
  const form = new ModalBuilder().setCustomId('krutt:add').setTitle('Add music');
  form.addLabelComponents((label) =>
    label
      .setLabel('Songs or links')
      .setDescription('One per line. YouTube, Spotify, Apple Music, SoundCloud or Audius.')
      .setTextInputComponent(
        new TextInputBuilder()
          .setCustomId('query')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1500)
          .setRequired(false),
      ),
  );
  if (own.length)
    form.addLabelComponents((label) =>
      label
        .setLabel('Or choose from your own')
        .setDescription('Sets to continue, favorites and recent songs')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('own')
            .setRequired(false)
            .setMinValues(0)
            .setMaxValues(Math.min(5, own.length))
            .addOptions(own.map(({ name, value }) => ({ label: name, value }))),
        ),
    );
  return form.addLabelComponents((label) =>
    label
      .setLabel('When')
      .setRadioGroupComponent(
        new RadioGroupBuilder()
          .setCustomId('when')
          .addOptions(
            { label: 'At the end of the queue', value: 'end', default: true },
            { label: 'Right after this song', value: 'next' },
            { label: 'Now', value: 'now' },
          ),
      ),
  );
}
export function readAddForm(fields: ModalSubmitFields) {
  const typed = fields.getTextInputValue('query'),
    own = fields.fields.has('own') ? fields.getStringSelectValues('own') : [],
    when = fields.getRadioGroup('when'),
    asked = [typed, ...own].filter((text) => text.trim());
  if (!asked.length) throw new UserError('Write a song or a link, or choose one of your own.');
  return {
    lines: musicLines(asked.join('\n')),
    options: { next: when === 'next' || when === 'now', immediate: when === 'now' },
  };
}

/** Discord allows this many choices. A long list of saved moments leaves room for even times. */
const CHOICES = 25,
  OWN_MOMENTS = 15,
  STEPS = [60, 300, 600];
/** Times that are easy to read, spread over the whole set. */
function evenTimes(duration: number, room: number) {
  const fits = (step: number) => Math.ceil(duration / step) - 1 <= room,
    step = STEPS.find(fits) ?? Math.ceil(duration / (room + 1) / 600) * 600,
    times: number[] = [];
  for (let time = step; time < duration; time += step) times.push(time);
  return times;
}
/** The Jump button. It names the song it was opened for, since another can play when it is sent. */
export function jumpForm(track: Track, moments: { name: string; seconds: number }[]) {
  const choices = new Map<number, string>();
  for (const { name, seconds } of moments)
    if (choices.size < OWN_MOMENTS && seconds > 0 && seconds < track.duration)
      choices.set(seconds, '⭐ ' + name);
  for (const time of evenTimes(track.duration, CHOICES - choices.size))
    if (!choices.has(time)) choices.set(time, formatTime(time));
  return new ModalBuilder()
    .setCustomId('krutt:jump:' + track.entryId)
    .setTitle('Jump in this set')
    .addLabelComponents(
      (label) =>
        label
          .setLabel('Time, such as 1:12:00')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId('time')
              .setStyle(TextInputStyle.Short)
              .setMaxLength(20)
              .setRequired(false),
          ),
      (label) =>
        label.setLabel('Or choose').setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('choice')
            .setRequired(false)
            .setMinValues(0)
            .addOptions(
              [...choices].map(([seconds, name]) => ({
                label: cut(name, 100),
                value: String(seconds),
              })),
            ),
        ),
    );
}
/** The time as it was written, or the seconds that were chosen. */
export function readJumpForm(fields: ModalSubmitFields) {
  const time = fields.getTextInputValue('time').trim() || fields.getStringSelectValues('choice')[0];
  if (!time) throw new UserError('Write a time, such as 1:12:00, or choose one.');
  return time;
}
