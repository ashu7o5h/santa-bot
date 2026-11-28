
const { SlashCommandBuilder } = require('discord.js');
const db = require('../database');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('event-status')
    .setDescription('Check the Santa vs Grinch event status.'),

  async execute(interaction) {
    const state = db.prepare(`
      SELECT paused, started_at, ends_at
      FROM event_state
      WHERE id = 1
    `).get();

    let status = 'Not started';

    if (state.started_at && state.ends_at) {
      status = 'Ended 🏁';
    } else if (state.started_at && state.paused) {
      status = 'Paused ⏸️';
    } else if (state.started_at) {
      status = 'Running 🟢';
    }

    await interaction.reply({
      content: `🎄 **Santa vs Grinch:** ${status}`,
      ephemeral: true
    });
  },
};
