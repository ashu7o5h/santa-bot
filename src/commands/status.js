
const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');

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

module.exports = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('See the active Santas and Grinches.'),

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

    const paused = Boolean(state.paused);
    const referenceTime = paused && state.paused_at
      ? state.paused_at
      : Date.now();

    const santas = getActiveSantas.all(referenceTime);
    const grinches = getActiveGrinches.all(referenceTime);

    const header = paused
      ? '⏸️ **The event is paused. Santa and Grinch timers are frozen.**'
      : '🎄 **The event is running.**';

    const lines = [header];

    lines.push('\n🎅 **Active Santas:**');

    if (santas.length === 0) {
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

    lines.push('\n💚 **Active Grinches:**');

    if (grinches.length === 0) {
      lines.push('No Grinches are active right now.');
    } else {
      for (const grinch of grinches) {
        const type = grinch.is_original
          ? 'Original Grinch'
          : 'Infected Grinch';

        const timer = paused
          ? ''
          : ` • ends <t:${Math.floor(grinch.expires_at / 1000)}:R>`;

        lines.push(`💚 <@${grinch.user_id}> • ${type}${timer}`);
      }
    }

    if (paused) {
      lines.push('\n⏸️ All event timers are currently frozen.');
    }

    return interaction.reply({
      content: lines.join('\n'),
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },
};
