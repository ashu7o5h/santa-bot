const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');

function cooldownMs() {
  return (Number(config.settings.giftCooldownMinutes) || 5) * 60 * 1000;
}
const MAX_SHOWN = 20;
const MAX_LENGTH = 1900;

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
    AND santa_id IS NOT NULL
`);

const getReceivedFrom = db.prepare(`
  SELECT giver_id AS user_id, COUNT(*) AS total
  FROM gift_log
  WHERE receiver_id = ?
  GROUP BY giver_id
  ORDER BY total DESC, MAX(created_at) DESC
  LIMIT ?
`);

const countReceivedFrom = db.prepare(`
  SELECT COUNT(DISTINCT giver_id) AS people
  FROM gift_log
  WHERE receiver_id = ?
`);

const getGivenTo = db.prepare(`
  SELECT receiver_id AS user_id, COUNT(*) AS total
  FROM gift_log
  WHERE giver_id = ?
  GROUP BY receiver_id
  ORDER BY total DESC, MAX(created_at) DESC
  LIMIT ?
`);

const countGivenTo = db.prepare(`
  SELECT COUNT(DISTINCT receiver_id) AS people
  FROM gift_log
  WHERE giver_id = ?
`);

function listPeople(rows, totalPeople) {
  const lines = rows.map(row => `• <@${row.user_id}> × ${row.total}`);

  if (totalPeople > rows.length) {
    lines.push(`…and ${totalPeople - rows.length} more.`);
  }

  return lines.length ? lines.join('\n') : 'No one yet.';
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('gifts')
    .setDescription('See your gifts, who gave you gifts, and who you gave gifts to.'),

  async execute(interaction) {
    const userId = interaction.user.id;
    const now = Date.now();
    const state = getState.get();
    const paused = Boolean(state && state.paused);
    const referenceTime = paused && state.paused_at ? state.paused_at : now;

    const received = getReceived.get(userId);
    const receivedCount = received ? received.gifts_received : 0;
    const terms = getTerms.all(userId, referenceTime);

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
      const lastGift = getLastGift.get(userId);
      const readyAt = lastGift && lastGift.last_at ? lastGift.last_at + cooldownMs() : 0;

      if (readyAt > now) {
        lines.push(`⏱️ You can gift again <t:${Math.ceil(readyAt / 1000)}:R>.`);
      } else {
        lines.push('✅ You can gift right now.');
      }
    }

    const receivedFrom = getReceivedFrom.all(userId, MAX_SHOWN);
    const receivedFromCount = countReceivedFrom.get(userId).people;
    const givenTo = getGivenTo.all(userId, MAX_SHOWN);
    const givenToCount = countGivenTo.get(userId).people;

    lines.push('');
    lines.push(`**Gifts received from (${receivedFromCount} people):**`);
    lines.push(listPeople(receivedFrom, receivedFromCount));
    lines.push('');
    lines.push(`**Gifts you gave to (${givenToCount} people):**`);
    lines.push(listPeople(givenTo, givenToCount));

    let content = lines.join('\n');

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