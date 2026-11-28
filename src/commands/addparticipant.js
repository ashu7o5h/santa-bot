const { SlashCommandBuilder } = require('discord.js');

const db = require('../database');
const config = require('../config');
const { logEvent } = require('../logger');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('addparticipant')
    .setDescription('Add a member back to the event.')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('The member to add back.')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!interaction.guild || interaction.guild.id !== config.guildId) {
      return interaction.reply({
        content: 'This command can only be used in the event server.',
        ephemeral: true
      });
    }

    const user = interaction.options.getUser('member');

    if (user.bot) {
      return interaction.reply({
        content: 'Bots cannot participate in the event.',
        ephemeral: true
      });
    }

    const scan = db.prepare(`
      SELECT guild_id
      FROM eligibility_scan
      WHERE id = 1
    `).get();

    if (!scan || scan.guild_id !== interaction.guild.id) {
      return interaction.reply({
        content: 'Run /count first to check eligibility.',
        ephemeral: true
      });
    }

    const member = await interaction.guild.members.fetch(user.id).catch(() => null);

    if (!member) {
      return interaction.reply({
        content: 'That member is not currently in the server.',
        ephemeral: true
      });
    }

    const record = db.prepare(`
      SELECT msg_count
      FROM users
      WHERE user_id = ?
    `).get(user.id);

    const minimum = config.settings.santaEligibilityMessages;
    const count = record ? record.msg_count : 0;

    if (count < minimum) {
      return interaction.reply({
        content: `${member.displayName} does not meet the ${minimum.toLocaleString()}-message requirement. Their recorded count is ${count.toLocaleString()}.`,
        ephemeral: true
      });
    }

    const addMember = db.transaction(() => {
      db.prepare(`
        INSERT INTO users (user_id, opted_out)
        VALUES (?, 0)
        ON CONFLICT(user_id)
        DO UPDATE SET opted_out = 0
      `).run(user.id);

      db.prepare(`
        INSERT INTO participants (guild_id, user_id, registered_at)
        VALUES (?, ?, ?)
        ON CONFLICT(guild_id, user_id) DO NOTHING
      `).run(interaction.guild.id, user.id, Date.now());
    });

    addMember();

    logEvent(`➕ ${interaction.user} added ${member} back to the event as a participant.`);

    await interaction.reply({
      content: `🎅 **${member.displayName} has been added back to the event!**`,
      ephemeral: true
    });
  },
};