
const {
  SlashCommandBuilder,
  PermissionFlagsBits
} = require('discord.js');

const db = require('../database');
const config = require('../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('eligible')
    .setDescription('Privately view event participants.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({
        content: 'You need Administrator permission to use this command.',
        ephemeral: true
      });
    }

    if (!interaction.guild || interaction.guild.id !== config.guildId) {
      return interaction.reply({
        content: 'This command can only be used in the configured event server.',
        ephemeral: true
      });
    }

    await interaction.deferReply({ ephemeral: true });

    try {
      const state = db.prepare(`
        SELECT guild_id, is_complete
        FROM count_state
        WHERE id = 1
      `).get();

      if (!state || state.guild_id !== interaction.guild.id || !state.is_complete) {
        return interaction.editReply(
          'No completed message scan was found. Run `/count` first or wait for the current scan to finish.'
        );
      }

      const scan = db.prepare(`
        SELECT scanned_at
        FROM eligibility_scan
        WHERE id = 1 AND guild_id = ?
      `).get(interaction.guild.id);

      if (!scan) {
        return interaction.editReply(
          'No completed eligibility results were found. Run `/count` again.'
        );
      }

      const minimum = config.settings.santaEligibilityMessages;
      const members = await interaction.guild.members.fetch();

      const results = db.prepare(`
        SELECT p.user_id, u.msg_count
        FROM participants p
        JOIN users u ON u.user_id = p.user_id
        WHERE p.guild_id = ?
          AND u.opted_out = 0
          AND (u.msg_count >= ? OR u.manual_participant = 1)
        ORDER BY u.msg_count DESC
      `).all(interaction.guild.id, minimum);

      const participants = results
        .filter(row => {
          const member = members.get(row.user_id);
          return member && !member.user.bot;
        })
        .map(row => {
          const member = members.get(row.user_id);

          return {
            name: member.displayName,
            userId: row.user_id,
            messages: row.msg_count
          };
        });

      const optedOutCount = db.prepare(`
        SELECT COUNT(*) AS count
        FROM users
        WHERE opted_out = 1
      `).get().count;

      if (participants.length === 0) {
        return interaction.editReply(
          `There are currently no registered participants.\n` +
          `Permanently opted out: **${optedOutCount}**`
        );
      }

      const lines = participants.map((member, index) =>
        `**${index + 1}.** ${member.name} (<@${member.userId}>) — **${member.messages.toLocaleString()} messages**`
      );

      const header =
        `🎅 **Santa vs Grinch Participants**\n` +
        `Message requirement: **${minimum.toLocaleString()}**\n` +
        `Participating members: **${participants.length}**\n` +
        `Permanently opted out: **${optedOutCount}**\n` +
        `Last recount: <t:${Math.floor(scan.scanned_at / 1000)}:F>\n\n`;

      const chunks = [];
      let current = header;

      for (const line of lines) {
        if (current.length + line.length + 1 > 1900) {
          chunks.push(current);
          current = '';
        }

        current += line + '\n';
      }

      if (current) chunks.push(current);

      await interaction.editReply({
        content: chunks[0],
        allowedMentions: { parse: [] }
      });

      for (const chunk of chunks.slice(1)) {
        await interaction.followUp({
          content: chunk,
          ephemeral: true,
          allowedMentions: { parse: [] }
        });
      }
    } catch (error) {
      console.error('Eligibility command failed:', error);

      await interaction.editReply(
        'Something went wrong while retrieving participants. Check the terminal.'
      );
    }
  }
};
