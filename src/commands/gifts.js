const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');
const { pagerRow } = require('../ui');

function cooldownMs() {
  return config.numberSetting('giftCooldownMinutes') * 60 * 1000;
}

// Discord messages are limited to 2000 characters. Pages stay under this size.
const PAGE_LIMIT = 1800;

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

// No LIMIT: every person is listed, and paging shows them all.
const getReceivedFrom = db.prepare(`
  SELECT giver_id AS user_id, COUNT(*) AS total
  FROM gift_log
  WHERE receiver_id = ?
  GROUP BY giver_id
  ORDER BY total DESC, MAX(created_at) DESC
`);

const getGivenTo = db.prepare(`
  SELECT receiver_id AS user_id, COUNT(*) AS total
  FROM gift_log
  WHERE giver_id = ?
  GROUP BY receiver_id
  ORDER BY total DESC, MAX(created_at) DESC
`);

// Builds the summary shown at the top of every page.
function buildHeader(userId) {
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

  return lines.join('\n');
}

// Every line of both lists, in order, with headings.
function buildEntries(userId) {
  const receivedFrom = getReceivedFrom.all(userId);
  const givenTo = getGivenTo.all(userId);
  const entries = [];

  entries.push(`**Gifts received from (${receivedFrom.length} people):**`);

  if (receivedFrom.length === 0) entries.push('No one yet.');

  for (const row of receivedFrom) {
    entries.push(`• <@${row.user_id}> × ${row.total}`);
  }

  entries.push('');
  entries.push(`**Gifts you gave to (${givenTo.length} people):**`);

  if (givenTo.length === 0) entries.push('No one yet.');

  for (const row of givenTo) {
    entries.push(`• <@${row.user_id}> × ${row.total}`);
  }

  return entries;
}

// Splits the summary and the lists into pages that each fit one message.
function buildPages(userId) {
  const header = buildHeader(userId);
  const entries = buildEntries(userId);
  const limit = Math.max(200, PAGE_LIMIT - header.length - 2);

  const pages = [];
  let body = [];
  let size = 0;

  for (const line of entries) {
    const added = line.length + 1;

    if (size + added > limit && body.length > 0) {
      pages.push(body);
      body = [];
      size = 0;
    }

    body.push(line);
    size += added;
  }

  pages.push(body);

  return pages.map(lines => `${header}\n\n${lines.join('\n')}`);
}

// Content and buttons for one page. Page numbers are clamped to the valid range.
function renderPage(userId, page) {
  const pages = buildPages(userId);
  const current = Math.min(Math.max(1, page), pages.length);

  return {
    content: pages[current - 1],
    components: pagerRow('gifts', current, pages.length, userId)
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('gifts')
    .setDescription('See your gifts, who gave you gifts, and who you gave gifts to.'),

  async execute(interaction) {
    const view = renderPage(interaction.user.id, 1);

    return interaction.reply({
      content: view.content,
      components: view.components,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },

  // Called by the Previous / Next buttons. Updates the same message in place.
  async showPage(interaction, page, ownerId) {
    const view = renderPage(ownerId, page);

    return interaction.update({
      content: view.content,
      components: view.components,
      allowedMentions: { parse: [] }
    });
  }
};