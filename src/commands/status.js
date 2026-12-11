const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const { dismissRow, pagerRow } = require('../ui');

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

function referenceTimeFor(state) {
  return state.paused && state.paused_at ? state.paused_at : Date.now();
}

function pageCount(state) {
  const total = getActiveGrinches.all(referenceTimeFor(state)).length;

  return Math.max(1, Math.ceil(total / MAX_SHOWN));
}

function buildPage(page, state) {
  const paused = Boolean(state.paused);
  const referenceTime = referenceTimeFor(state);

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

  return lines.join('\n');
}

// Builds the content and buttons for one page. Page numbers are clamped to the valid range.
function renderPage(page, ownerId) {
  const state = getState.get();

  if (!state || !state.started_at) {
    return { content: 'The event has not started yet.', components: dismissRow(ownerId) };
  }

  if (state.ends_at) {
    return { content: 'The event has ended.', components: dismissRow(ownerId) };
  }

  const totalPages = pageCount(state);
  const current = Math.min(Math.max(1, page), totalPages);

  return {
    content: buildPage(current, state),
    components: pagerRow('status', current, totalPages, ownerId)
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('See who the Santas and Grinches are right now.'),

  async execute(interaction) {
    const view = renderPage(1, interaction.user.id);

    return interaction.reply({
      content: view.content,
      components: view.components,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },

  // Called by the Previous / Next buttons. Updates the same message in place.
  async showPage(interaction, page, ownerId) {
    const view = renderPage(page, ownerId);

    return interaction.update({
      content: view.content,
      components: view.components,
      allowedMentions: { parse: [] }
    });
  },

  buildPage
};