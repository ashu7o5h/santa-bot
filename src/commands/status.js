
const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');

const MAX_SHOWN = 20;

const getState = db.prepare(`
  SELECT paused, paused_at, started_at, ends_at
  FROM event_state
  WHERE id = 1
`);

const getActiveSantas = db.prepare(`
  SELECT user_id, santa_type, expires_at
  FROM santas
  WHERE expires_at > ?
  ORDER BY expires_at ASC
`);

const getActiveGrinches = db.prepare(`
  SELECT user_id, is_original, expires_at
  FROM grinches
  WHERE expires_at > ?
  ORDER BY is_original DESC, expires_at ASC
`);

function buildPage(page, state) {
  const paused = Boolean(state.paused);
  const referenceTime = paused && state.paused_at
    ? state.paused_at
    : Date.now();

  const santas = getActiveSantas.all(referenceTime);
  const grinches = getActiveGrinches.all(referenceTime);

  const totalPages = Math.max(1, Math.ceil(grinches.length / MAX_SHOWN));

  if (page < 1 || page > totalPages) {
    return null;
  }

  const header = paused
    ? '⏸️ **The event is paused.** Timers are frozen.'
    : '🎄 **The event is running.**';

  const lines = [header, ''];

  if (page === 1) {
    lines.push(`**Santas (${santas.length}):**`);

    if (!santas.length) {
      lines.push('No Santas are active right now.');
    } else {
      for (const santa of santas) {
        const type = santa.santa_type === 'shared'
          ? 'Shared Santa'
          : 'Santa';

        const timer = paused
          ? ''
          : ` • ends <t:${Math.floor(santa.expires_at / 1000)}:R>`;

        lines.push(`🎅 <@${santa.user_id}> • ${type}${timer}`);
      }
    }

    lines.push('');
  }

  const start = (page - 1) * MAX_SHOWN;
  const pageGrinches = grinches.slice(start, start + MAX_SHOWN);

  lines.push(`**Grinches (${grinches.length}) — Page ${page}/${totalPages}:**`);

  if (!pageGrinches.length) {
    lines.push('No Grinches are active right now.');
  } else {
    for (const grinch of pageGrinches) {
      const type = grinch.is_original
        ? 'Original Grinch'
        : 'Grinch';

      const timer = paused
        ? ''
        : ` • ends <t:${Math.floor(grinch.expires_at / 1000)}:R>`;

      lines.push(`👿 <@${grinch.user_id}> • ${type}${timer}`);
    }
  }

  lines.push('');
  lines.push(`To view another page, send \`.page ${page < totalPages ? page + 1 : 1}\`.`);

  return lines.join('\n');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('See who the Santas and Grinches are right now.'),

  async execute(interaction) {
    const state = getState.get();

    if (!state || !state.started_at) {
      return interaction.reply({
        content: 'The event has not started yet.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (state.ends_at) {
      return interaction.reply({
        content: 'The event has ended.',
        flags: MessageFlags.Ephemeral
      });
    }

    const content = buildPage(1, state);

    try {
      await interaction.user.send({
        content,
        allowedMentions: { parse: [] }
      });

      return interaction.reply({
        content: '📩 I have sent the event status to your DMs!',
        flags: MessageFlags.Ephemeral
      });
    } catch {
      return interaction.reply({
        content: '❌ I could not DM you. Please enable DMs from server members and use `/status` again in #bots.',
        flags: MessageFlags.Ephemeral
      });
    }
  },

  buildPage
};
