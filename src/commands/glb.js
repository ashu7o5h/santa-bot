const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');

const MAX_LENGTH = 1900;

const getTop = db.prepare(`
  SELECT infector_id AS user_id, COUNT(*) AS total
  FROM infection_log
  GROUP BY infector_id
  ORDER BY total DESC, MAX(created_at) ASC
  LIMIT 10
`);

const medals = ['🥇', '🥈', '🥉'];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('glb')
    .setDescription('See the top 10 Grinches by infections made.'),

  async execute(interaction) {
    const rows = getTop.all();

    if (rows.length === 0) {
      return interaction.reply({
        content: '👿 No infections have been recorded yet.',
        flags: MessageFlags.Ephemeral
      });
    }

    const lines = rows.map((row, index) => {
      const place = medals[index] || `**${index + 1}.**`;
      const plural = row.total === 1 ? 'infection' : 'infections';

      return `${place} <@${row.user_id}> • ${row.total} ${plural}`;
    });

    let content = `👿 **Top Grinches**\n\n${lines.join('\n')}`;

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