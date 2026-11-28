const { SlashCommandBuilder } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check whether the Santa vs Grinch bot is online.'),
  async execute(interaction) {
    await interaction.reply({
      content: `Pong! 🏓 API latency: ${Math.round(interaction.client.ws.ping)}ms`,
      ephemeral: true,
    });
  },
};
