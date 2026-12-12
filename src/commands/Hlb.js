const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');

const MAX_LENGTH = 1900;

const getTop = db.prepare(`
  SELECT healer_id AS user_id, COUNT(*) AS total
  FROM heal_log
  GROUP BY healer_id
  ORDER BY total DESC, MAX(created_at) ASC
  LIMIT 10
`);

const medals = ['🥇', '🥈', '🥉'];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('hlb')
    .setDescription('See the top 10 Santas by Grinches healed.'),

  async execute(interaction) {
    const rows = getTop.all();

    if (rows.length === 0) {
      return interaction.reply({
        content: '💚 No heals have been recorded yet.',
        flags: MessageFlags.Ephemeral
      });
    }

    const lines = rows.map((row, index) => {
      const place = medals[index] || `**${index + 1}.**`;
      const plural = row.total === 1 ? 'heal' : 'heals';

      return `${place} <@${row.user_id}> • ${row.total} ${plural}`;
    });

    let content = `💚 **Top Healers**\n\n${lines.join('\n')}`;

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