const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');

const getTop = db.prepare(`
  SELECT u.user_id, u.gifts_received
  FROM users u
  LEFT JOIN (
    SELECT receiver_id, MAX(created_at) AS last_at
    FROM gift_log
    GROUP BY receiver_id
  ) g ON g.receiver_id = u.user_id
  WHERE u.gifts_received > 0
  ORDER BY u.gifts_received DESC, COALESCE(g.last_at, 0) ASC, u.user_id ASC
  LIMIT 10
`);

const medals = ['🥇', '🥈', '🥉'];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('lb')
    .setDescription('See the top 10 most gifted members.'),

  async execute(interaction) {
    const rows = getTop.all();

    if (rows.length === 0) {
      return interaction.reply({
        content: '🎁 No gifts have been given yet.',
        flags: MessageFlags.Ephemeral
      });
    }

    const lines = rows.map((row, index) => {
      const place = medals[index] || `**${index + 1}.**`;
      const plural = row.gifts_received === 1 ? 'gift' : 'gifts';

      return `${place} <@${row.user_id}> • ${row.gifts_received} ${plural}`;
    });

    return interaction.reply({
      content: `🏆 **Most gifted members**\n\n${lines.join('\n')}`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },
};