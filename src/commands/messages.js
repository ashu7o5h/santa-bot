
const { SlashCommandBuilder } = require('discord.js');
const db = require('../database');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('messages')
    .setDescription("Check a member's total message count.")
    .addUserOption(option =>
      option
        .setName('user')
        .setDescription('The member whose messages you want to check.')
        .setRequired(true)
    ),

  async execute(interaction) {
    const user = interaction.options.getUser('user');

    const result = db.prepare(`
      SELECT msg_count
      FROM users
      WHERE user_id = ?
    `).get(user.id);

    const count = result ? result.msg_count : 0;

    await interaction.reply({
      content: `**${user.username}** has sent **${count.toLocaleString()}** messages.`,
      ephemeral: true
    });
  },
};
