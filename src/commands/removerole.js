const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const config = require('../config');
const { endRoleRecords } = require('../roles');
const { logEvent } = require('../logger');

const specialIds = new Set(config.giftAllowedUserIds || []);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('removerole')
    .setDescription('Remove the Santa or Grinch role from a member. Special users only.')
    .addStringOption(option =>
      option
        .setName('type')
        .setDescription('Which role to remove.')
        .setRequired(true)
        .addChoices(
          { name: 'Santa', value: 'santa' },
          { name: 'Grinch', value: 'grinch' }
        )
    )
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('The member to remove the role from.')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!specialIds.has(interaction.user.id)) {
      return interaction.reply({
        content: 'Only special users can remove Santa or Grinch roles.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (!interaction.guild || interaction.guild.id !== config.guildId) {
      return interaction.reply({
        content: 'This command can only be used in the event server.',
        flags: MessageFlags.Ephemeral
      });
    }

    const type = interaction.options.getString('type', true);
    const target = interaction.options.getUser('member', true);
    const member = interaction.options.getMember('member');

    const roleId = type === 'santa' ? config.roles.santa : config.roles.grinch;
    const roleName = type === 'santa' ? 'Santa' : 'Grinch';

    if (!roleId) {
      return interaction.reply({
        content: `The ${roleName} role is not set up in the bot's settings.`,
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let hadRole = false;

    if (member && member.roles.cache.has(roleId)) {
      try {
        await member.roles.remove(roleId, `${roleName} role removed by ${interaction.user.tag}`);
        hadRole = true;
      } catch (error) {
        console.error(`Could not remove the ${roleName} role from ${target.id}:`, error);

        return interaction.editReply({
          content: `❌ I could not remove the ${roleName} role. Check that the bot's role is above it and can manage roles.`
        });
      }
    }

    const endedRecords = endRoleRecords(type, target.id, Date.now());

    if (!hadRole && endedRecords === 0) {
      return interaction.editReply({
        content: `${target} does not have the ${roleName} role or an active ${roleName} term.`
      });
    }

    await logEvent(
      `🛡️ ${interaction.user} removed the ${roleName} role from <@${target.id}>. ` +
      `${endedRecords > 0 ? 'Their active term was ended in the database.' : 'No active term needed ending.'}`
    );

    return interaction.editReply({
      content: `✅ The ${roleName} role was removed from ${target}.`,
      allowedMentions: { parse: [] }
    });
  },
};