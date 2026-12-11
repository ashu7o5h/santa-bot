const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');

const MINUTE_MS = 60 * 1000;
function grinchCooldownMs() {
  return (Number(config.settings.grinchCooldownMinutes) || 20) * MINUTE_MS;
}
function healCooldownMs() {
  return (Number(config.settings.healCooldownMinutes) || 30) * MINUTE_MS;
}
function giftCooldownMs() {
  return (Number(config.settings.giftCooldownMinutes) || 5) * MINUTE_MS;
}
const MAX_LENGTH = 1900;

const getState = db.prepare(`
  SELECT paused, paused_at, started_at, ends_at
  FROM event_state
  WHERE id = 1
`);

const getUserRow = db.prepare(`
  SELECT msg_count, opted_out, manual_participant, gifts_received, last_healed_at
  FROM users
  WHERE user_id = ?
`);

const isParticipant = db.prepare(`
  SELECT 1
  FROM participants
  WHERE guild_id = ?
    AND user_id = ?
  LIMIT 1
`);

const getSantaRows = db.prepare(`
  SELECT santa_type, gifts_left, expires_at
  FROM santas
  WHERE user_id = ?
  ORDER BY expires_at ASC
`);

const getGrinchRow = db.prepare(`
  SELECT is_original, expires_at, last_spread_at, immune_until
  FROM grinches
  WHERE user_id = ?
`);

const getLastGift = db.prepare(`
  SELECT MAX(created_at) AS last_at
  FROM gift_log
  WHERE giver_id = ?
    AND santa_id IS NOT NULL
`);

const countGiftsGiven = db.prepare(`
  SELECT COUNT(*) AS total
  FROM gift_log
  WHERE giver_id = ?
`);

function ts(ms) {
  return `<t:${Math.floor(ms / 1000)}:R>`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('condition')
    .setDescription('Show a member\'s event condition. Shows your own if no member is given.')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('The member to check.')
        .setRequired(false)
    ),

  async execute(interaction) {
    if (!interaction.guild || interaction.guild.id !== config.guildId) {
      return interaction.reply({
        content: 'This command can only be used in the event server.',
        flags: MessageFlags.Ephemeral
      });
    }

    const target = interaction.options.getUser('member') || interaction.user;
    const userId = target.id;
    const now = Date.now();

    const state = getState.get();
    const paused = Boolean(state && state.paused);
    const ref = paused && state.paused_at ? state.paused_at : now;

    const lines = [];

    let eventLine;

    if (!state || !state.started_at) eventLine = 'Event: not started';
    else if (state.ends_at) eventLine = 'Event: ended';
    else if (paused) eventLine = 'Event: paused (timers frozen)';
    else eventLine = 'Event: running';

    lines.push(`🔎 **Condition of ${target}**`, eventLine, '');

    const row = getUserRow.get(userId);
    const registered = Boolean(isParticipant.get(config.guildId, userId));

    lines.push('**Participation**');
    lines.push(registered ? '✅ Registered participant' : '❌ Not a registered participant');
    lines.push(`Messages: ${row ? row.msg_count : 0}${row && row.manual_participant ? ' • added manually' : ''}`);

    if (row && row.opted_out) lines.push('🔒 Opted out');

    lines.push('');

    const santas = getSantaRows.all(userId).filter(santa => santa.expires_at > ref);

    lines.push('**Santa**');

    if (santas.length === 0) {
      lines.push('Not an active Santa');
    } else {
      for (const santa of santas) {
        const label = santa.santa_type === 'shared' ? 'Shared Santa' : 'Santa';
        lines.push(`🎅 ${label} • ${santa.gifts_left} gifts left • ends ${ts(santa.expires_at)}`);
      }
    }

    lines.push('');

    const grinch = getGrinchRow.get(userId);
    const activeGrinch = grinch && grinch.expires_at > ref;

    lines.push('**Grinch**');

    if (activeGrinch) {
      lines.push(`👿 ${grinch.is_original ? 'Original Grinch' : 'Infected Grinch'} • ends ${ts(grinch.expires_at)}`);
    } else {
      lines.push('Not an active Grinch');
    }

    if (grinch && grinch.immune_until && grinch.immune_until > ref) {
      lines.push(`🛡️ Immune until ${ts(grinch.immune_until)}`);
    }

    if (activeGrinch) {
      if (grinch.last_spread_at && ref < grinch.last_spread_at + grinchCooldownMs()) {
        lines.push(`⏱️ Next infection ${ts(grinch.last_spread_at + grinchCooldownMs())}`);
      } else {
        lines.push('✅ Can infect now');
      }
    }

    lines.push('');

    lines.push('**Santa cooldowns**');

    if (santas.length > 0) {
      const lastGift = getLastGift.get(userId);

      if (lastGift && lastGift.last_at && ref < lastGift.last_at + giftCooldownMs()) {
        lines.push(`⏱️ Next gift ${ts(lastGift.last_at + giftCooldownMs())}`);
      } else {
        lines.push('✅ Can gift now');
      }
    }

    if (row && row.last_healed_at && ref < row.last_healed_at + healCooldownMs()) {
      lines.push(`⏱️ Next heal ${ts(row.last_healed_at + healCooldownMs())}`);
    } else if (santas.length > 0) {
      lines.push('✅ Can heal now');
    } else if (!row || !row.last_healed_at) {
      lines.push('No heal used yet');
    }

    lines.push('');

    const given = countGiftsGiven.get(userId).total;

    lines.push('**Gifts**');
    lines.push(`🎁 Received: ${row ? row.gifts_received : 0}`);
    lines.push(`🎁 Given: ${given}`);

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