const { SlashCommandBuilder, MessageFlags, ApplicationCommandOptionType } = require('discord.js');

const db = require('../database');

const DAY_MS = 24 * 60 * 60 * 1000;

// "Today" starts at midnight in India time (UTC+05:30).
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const MAX_LENGTH = 1900;
const medals = ['🥇', '🥈', '🥉'];

function todayStartMs(now = Date.now()) {
  return Math.floor((now + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
}

const boards = {
  heal: {
    title: '💚 Top Healers Today',
    empty: 'No heals today yet.',
    unit: ['heal', 'heals'],
    query: db.prepare(`
      SELECT healer_id AS user_id, COUNT(*) AS total
      FROM heal_log
      WHERE created_at >= ?
      GROUP BY healer_id
      ORDER BY total DESC, MAX(created_at) ASC
      LIMIT 10
    `)
  },
  grinch: {
    title: '🦠 Top Infectors Today',
    empty: 'No infections today yet.',
    unit: ['infection', 'infections'],
    query: db.prepare(`
      SELECT infector_id AS user_id, COUNT(*) AS total
      FROM infection_log
      WHERE created_at >= ?
      GROUP BY infector_id
      ORDER BY total DESC, MAX(created_at) ASC
      LIMIT 10
    `)
  },
  gift: {
    title: '🎁 Top Gift Givers Today',
    empty: 'No gifts given today yet.',
    unit: ['gift', 'gifts'],
    query: db.prepare(`
      SELECT giver_id AS user_id, COUNT(*) AS total
      FROM gift_log
      WHERE created_at >= ?
      GROUP BY giver_id
      ORDER BY total DESC, MAX(created_at) ASC
      LIMIT 10
    `)
  }
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('dlb')
    .setDescription("Today's leaderboard for heals, infections, or gifts.")
    .addStringOption(option =>
      option
        .setName('type')
        .setDescription('Which leaderboard to show.')
        .setRequired(true)
        .addChoices(
          { name: 'heal', value: 'heal' },
          { name: 'grinch', value: 'grinch' },
          { name: 'gift', value: 'gift' }
        )
    ),

  async execute(interaction) {
    const type = interaction.options.getString('type', true);
    const board = boards[type];

    if (!board) {
      return interaction.reply({
        content: 'Choose heal, grinch, or gift.',
        flags: MessageFlags.Ephemeral
      });
    }

    const rows = board.query.all(todayStartMs());

    let content;

    if (rows.length === 0) {
      content = `${board.title}\n\n${board.empty}`;
    } else {
      const lines = rows.map((row, index) => {
        const place = medals[index] || `**${index + 1}.**`;
        const unit = row.total === 1 ? board.unit[0] : board.unit[1];

        return `${place} <@${row.user_id}> • ${row.total} ${unit}`;
      });

      content = `${board.title}\n\n${lines.join('\n')}`;
    }

    if (content.length > MAX_LENGTH) {
      content = content.slice(0, MAX_LENGTH) + '…';
    }

    return interaction.reply({
      content: `${content}\n\n*Resets at midnight India time.*`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  },
};