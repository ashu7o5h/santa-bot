const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');

const getState = db.prepare(`
  SELECT paused, paused_at, started_at, ends_at
  FROM event_state
  WHERE id = 1
`);

const countSantas = db.prepare(`
  SELECT COUNT(*) AS total
  FROM santas
  WHERE expires_at > ?
`);

const countGrinches = db.prepare(`
  SELECT COUNT(*) AS total, COALESCE(SUM(is_original), 0) AS originals
  FROM grinches
  WHERE expires_at > ?
`);

function statusLabel(state) {
  if (!state || !state.started_at) return 'Not started';
  if (state.ends_at) return 'Ended 🏁';
  if (state.paused) return 'Paused ⏸️ (timers frozen)';

  return 'Running 🟢';
}

function minutes(value) {
  return `${value} ${value === 1 ? 'minute' : 'minutes'}`;
}

function hours(value) {
  return `${value} ${value === 1 ? 'hour' : 'hours'}`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('event-status')
    .setDescription('See the event status, active Santas and Grinches, and the current rules.'),

  async execute(interaction) {
    const now = Date.now();
    const state = getState.get();
    const paused = Boolean(state && state.paused);
    const referenceTime = paused && state.paused_at ? state.paused_at : now;

    const santas = countSantas.get(referenceTime).total;
    const grinches = countGrinches.get(referenceTime);

    const lines = [
      `🎄 **Santa vs Grinch:** ${statusLabel(state)}`,
      '',
      `🎅 Active Santas: **${santas}**`,
      `👿 Active Grinches: **${grinches.total}** (${grinches.originals} original)`,
      '',
      '**Current rules**',
      `🦠 Infection cooldown: **${minutes(config.numberSetting('grinchCooldownMinutes'))}**`,
      `🛡️ New Grinch grace period: **${minutes(config.numberSetting('newGrinchGraceMinutes'))}**`,
      `💚 Heal cooldown: **${minutes(config.numberSetting('healCooldownMinutes'))}**`,
      `🎁 Gift cooldown: **${minutes(config.numberSetting('giftCooldownMinutes'))}**`,
      `🎁 Gifts per Santa term: **${config.numberSetting('santaGifts')}**`,
      `🎁 Max gifts to one person per term: **${config.numberSetting('maxGiftsPerRecipient')}**`,
      `👿 Grinch term length: **${hours(config.numberSetting('grinchDurationHours'))}**`
    ];

    return interaction.reply({
      content: lines.join('\n'),
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },
};