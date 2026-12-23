import {
  ModalBuilder,
  RadioGroupBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ModalSubmitFields,
} from 'discord.js';
import { musicLines } from './music-links.ts';
import { UserError } from './types.ts';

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
