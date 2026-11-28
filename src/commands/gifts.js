const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');

const cooldownMs = (Number(config.settings.giftCooldownMinutes) || 5) * 60 * 1000;

const getState = db.prepare(`
  SELECT paused, paused_at
  FROM event_state
  WHERE id = 1
`);

const getReceived = db.prepare(`
  SELECT gifts_received
  FROM users
  WHERE user_id = ?
`);

const getTerms = db.prepare(`
  SELECT santa_type, gifts_left, expires_at
  FROM santas
  WHERE user_id = ?
    AND expires_at > ?
  ORDER BY expires_at ASC
`);

const getLastGift = db.prepare(`
  SELECT MAX(created_at) AS last_at
  FROM gift_log
  WHERE giver_id = ?
`);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('gifts')
    .setDescription('See how many gifts you have.'),

  async execute(interaction) {
    const now = Date.now();
    const state = getState.get();
    const paused = Boolean(state && state.paused);
    const referenceTime = paused && state.paused_at ? state.paused_at : now;

    const received = getReceived.get(interaction.user.id);
    const receivedCount = received ? received.gifts_received : 0;
    const terms = getTerms.all(interaction.user.id, referenceTime);

    const lines = [`🎁 **Gifts received:** ${receivedCount}`];

    let totalLeft = 0;

    for (const term of terms) {
      const label = term.santa_type === 'shared' ? 'Shared Santa' : 'Santa';
      const timer = paused
        ? ''
        : ` • ends <t:${Math.floor(term.expires_at / 1000)}:R>`;
      const plural = term.gifts_left === 1 ? 'gift' : 'gifts';

      totalLeft += term.gifts_left;

      lines.push(`🎅 **${label}:** ${term.gifts_left} ${plural} left to give${timer}`);
    }

    if (terms.length > 0 && paused) {
      lines.push('⏸️ The event is paused, so gifting is on hold.');
    } else if (terms.length > 0 && totalLeft > 0) {
      const lastGift = getLastGift.get(interaction.user.id);
      const readyAt = lastGift && lastGift.last_at ? lastGift.last_at + cooldownMs : 0;

      if (readyAt > now) {
        lines.push(`⏱️ You can gift again <t:${Math.ceil(readyAt / 1000)}:R>.`);
      } else {
        lines.push('✅ You can gift right now.');
      }
    }

    return interaction.reply({
      content: lines.join('\n'),
      flags: MessageFlags.Ephemeral
    });
  },
};