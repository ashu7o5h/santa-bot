const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');

const MAX_LENGTH = 1900;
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
  LIMIT ?
`);

const countActiveSantas = db.prepare(`
  SELECT COUNT(*) AS total
  FROM santas
  WHERE expires_at > ?
`);

const getActiveGrinches = db.prepare(`
  SELECT user_id, is_original, expires_at
  FROM grinches
  WHERE expires_at > ?
  ORDER BY is_original DESC, expires_at ASC
  LIMIT ?
`);

const countActiveGrinches = db.prepare(`
  SELECT COUNT(*) AS total
  FROM grinches
  WHERE expires_at > ?
`);

function listLines(rows, total, render) {
  const lines = rows.map(render);

  if (total > rows.length) {
    lines.push(`…and ${total - rows.length} more.`);
  }

  return lines;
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

    const paused = Boolean(state.paused);
    const referenceTime = paused && state.paused_at ? state.paused_at : Date.now();

    const santaTotal = countActiveSantas.get(referenceTime).total;
    const grinchTotal = countActiveGrinches.get(referenceTime).total;

    const santas = getActiveSantas.all(referenceTime, MAX_SHOWN);
    const grinches = getActiveGrinches.all(referenceTime, MAX_SHOWN);

    const header = paused
      ? '⏸️ **The event is paused.** Timers are frozen.'
      : '🎄 **The event is running.**';

    const santaLines = listLines(santas, santaTotal, santa => {
      const type = santa.santa_type === 'shared' ? 'Shared Santa' : 'Santa';
      const timer = paused ? '' : ` • ends <t:${Math.floor(santa.expires_at / 1000)}:R>`;

      return `🎅 <@${santa.user_id}> • ${type}${timer}`;
    });

    const grinchLines = listLines(grinches, grinchTotal, grinch => {
      const type = grinch.is_original ? 'Original Grinch' : 'Grinch';
      const timer = paused ? '' : ` • ends <t:${Math.floor(grinch.expires_at / 1000)}:R>`;

      return `👿 <@${grinch.user_id}> • ${type}${timer}`;
    });

    const sections = [
      header,
      '',
      `**Santas (${santaTotal}):**`,
      santaLines.length ? santaLines.join('\n') : 'No Santas are active right now.',
      '',
      `**Grinches (${grinchTotal}):**`,
      grinchLines.length ? grinchLines.join('\n') : 'No Grinches are active right now.'
    ];

    let content = sections.join('\n');

    if (content.length > MAX_LENGTH) {
      content = content.slice(0, MAX_LENGTH) + '…';
    }

    return interaction.reply({
      content,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },
};