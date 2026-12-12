const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');

const MINUTE_MS = 60 * 1000;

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

const getViewerGrinch = db.prepare(`
  SELECT last_spread_at
  FROM grinches
  WHERE user_id = ?
`);

const getViewerInfected = db.prepare(`
  SELECT MAX(created_at) AS at
  FROM infection_log
  WHERE target_id = ?
`);

const getViewerHeal = db.prepare(`
  SELECT last_healed_at
  FROM users
  WHERE user_id = ?
`);

const getViewerGift = db.prepare(`
  SELECT MAX(created_at) AS at
  FROM gift_log
  WHERE giver_id = ?
    AND santa_id IS NOT NULL
`);

function statusLabel(state) {
  if (!state || !state.started_at) return 'Not started';
  if (state.ends_at) return 'Ended 🏁';
  if (state.paused) return 'Paused ⏸️ (timers frozen)';

  return 'Running 🟢';
}

// Time a cooldown ends, or "ready" if it has already ended.
function readyText(lastAt, cooldownMs, now) {
  if (!lastAt) return 'ready';

  const readyAt = lastAt + cooldownMs;

  return readyAt > now ? `<t:${Math.ceil(readyAt / 1000)}:R>` : 'ready';
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('event-status')
    .setDescription('See the event status, who is active, and your cooldowns.'),

  async execute(interaction) {
    const now = Date.now();
    const userId = interaction.user.id;
    const state = getState.get();
    const paused = Boolean(state && state.paused);
    const referenceTime = paused && state.paused_at ? state.paused_at : now;

    const lines = [`🎄 **Santa vs Grinch:** ${statusLabel(state)}`];

    const santas = countSantas.get(referenceTime).total;
    const grinches = countGrinches.get(referenceTime);

    lines.push('');
    lines.push(`🎅 Active Santas: **${santas}**`);
    lines.push(`👿 Active Grinches: **${grinches.total}** (${grinches.originals} original)`);

    const viewerGrinch = getViewerGrinch.get(userId);
    const infectedAt = getViewerInfected.get(userId)?.at ?? null;
    const healAt = getViewerHeal.get(userId)?.last_healed_at ?? null;
    const giftAt = getViewerGift.get(userId)?.at ?? null;

    const infectCooldown = config.numberSetting('grinchCooldownMinutes') * MINUTE_MS;
    const graceMs = config.numberSetting('newGrinchGraceMinutes') * MINUTE_MS;

    lines.push('');
    lines.push('**Your cooldowns**');
    lines.push(`🦠 Next infection: ${readyText(viewerGrinch?.last_spread_at ?? null, infectCooldown, now)}`);

    if (infectedAt && infectedAt + graceMs > now) {
      lines.push(`🦠 Infection unlocks after being infected: <t:${Math.ceil((infectedAt + graceMs) / 1000)}:R>`);
    }

    lines.push(`💚 Next heal: ${readyText(healAt, config.numberSetting('healCooldownMinutes') * MINUTE_MS, now)}`);
    lines.push(`🎁 Next gift: ${readyText(giftAt, config.numberSetting('giftCooldownMinutes') * MINUTE_MS, now)}`);

    return interaction.reply({
      content: lines.join('\n'),
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },
};