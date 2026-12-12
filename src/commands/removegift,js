const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');
const { logEvent } = require('../logger');

const seniorIds = new Set(config.giftAllowedUserIds || []);

// The most recent gifts this member received.
const getRecentReceived = db.prepare(`
  SELECT id, santa_id
  FROM gift_log
  WHERE receiver_id = ?
  ORDER BY id DESC
  LIMIT ?
`);

const deleteGift = db.prepare(`
  DELETE FROM gift_log
  WHERE id = ?
`);

// Returns the gift to the Santa term it came from.
const refundSantaGift = db.prepare(`
  UPDATE santas
  SET gifts_left = gifts_left + 1
  WHERE id = ?
`);

const lowerReceived = db.prepare(`
  UPDATE users
  SET gifts_received = MAX(0, gifts_received - ?)
  WHERE user_id = ?
`);

const removeGiftsTx = db.transaction((memberId, amount) => {
  const rows = getRecentReceived.all(memberId, amount);

  if (rows.length === 0) return { error: 'none' };

  for (const row of rows) {
    deleteGift.run(row.id);

    if (row.santa_id !== null) {
      refundSantaGift.run(row.santa_id);
    }
  }

  lowerReceived.run(rows.length, memberId);

  return { ok: true, removed: rows.length };
});

module.exports = {
  data: new SlashCommandBuilder()
    .setName('removegift')
    .setDescription('Remove the latest gift(s) a member received. Senior members only.')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('The member to remove gifts from.')
        .setRequired(true)
    )
    .addIntegerOption(option =>
      option
        .setName('amount')
        .setDescription('How many of the latest gifts to remove. Defaults to 1.')
        .setMinValue(1)
        .setRequired(false)
    ),

  async execute(interaction) {
    if (!seniorIds.has(interaction.user.id)) {
      return interaction.reply({
        content: 'Only senior members can remove gifts.',
        flags: MessageFlags.Ephemeral
      });
    }

    const member = interaction.options.getUser('member', true);
    const amount = interaction.options.getInteger('amount') || 1;

    const result = removeGiftsTx.immediate(member.id, amount);

    if (!result.ok) {
      return interaction.reply({
        content: `${member} has no gifts to remove.`,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] }
      });
    }

    const plural = result.removed === 1 ? 'gift' : 'gifts';
    const note = result.removed < amount
      ? ` They only had ${result.removed} to remove.`
      : '';

    logEvent(`↩️ ${interaction.user} removed ${result.removed} ${plural} from ${member}.`);

    return interaction.reply({
      content: `↩️ Removed ${result.removed} ${plural} from ${member}.${note} Santa balances were restored where the gifts came from a Santa term.`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },
};