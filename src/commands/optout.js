const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');
const { logEvent } = require('../logger');
const { endRoleRecords } = require('../roles');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('optout')
    .setDescription('Permanently opt out of the Santa vs Grinch event.'),

  async execute(interaction) {
    if (!interaction.guild) {
      return interaction.reply({
        content: 'You can only use this command inside the event server.',
        flags: MessageFlags.Ephemeral
      });
    }

    const alreadyOptedOut = db.prepare(`
      SELECT opted_out
      FROM users
      WHERE user_id = ?
    `).get(interaction.user.id);

    if (alreadyOptedOut?.opted_out === 1) {
      return interaction.reply({
        content: 'You have already permanently opted out of this event.',
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const now = Date.now();

    const optOut = db.transaction(() => {
      db.prepare(`
        INSERT INTO users (user_id, opted_out)
        VALUES (?, 1)
        ON CONFLICT(user_id)
        DO UPDATE SET opted_out = 1
      `).run(interaction.user.id);

      db.prepare(`
        DELETE FROM participants
        WHERE guild_id = ? AND user_id = ?
      `).run(interaction.guild.id, interaction.user.id);

      const santaEnded = endRoleRecords('santa', interaction.user.id, now);
      const grinchEnded = endRoleRecords('grinch', interaction.user.id, now);

      return { santaEnded, grinchEnded };
    });

    const ended = optOut();

    const rolesToRemove = [config.roles.santa, config.roles.grinch].filter(Boolean);
    let roleProblem = false;

    if (rolesToRemove.length > 0) {
      try {
        const member = await interaction.guild.members.fetch(interaction.user.id);

        for (const roleId of rolesToRemove) {
          if (!member.roles.cache.has(roleId)) continue;

          await member.roles.remove(roleId, 'Opted out of the Santa vs Grinch event');
        }
      } catch (error) {
        roleProblem = true;
        console.error(`Could not remove event roles from ${interaction.user.id} after opt-out:`, error);
      }
    }

    const endedParts = [];

    if (ended.santaEnded > 0) endedParts.push('Santa term ended');
    if (ended.grinchEnded > 0) endedParts.push('Grinch term ended');

    logEvent(
      `🔒 ${interaction.user} permanently opted out and was removed from the participants list.` +
      (endedParts.length ? ` ${endedParts.join(', ')}.` : '') +
      (roleProblem ? ' ⚠️ Their event roles could not all be removed automatically.' : '')
    );

    await interaction.editReply({
      content:
        '🔒 **You have permanently opted out of the Santa vs Grinch event.**\n\n' +
        (ended.santaEnded > 0 || ended.grinchEnded > 0
          ? 'Your active Santa or Grinch term has been ended, and your event roles have been removed.\n\n'
          : '') +
        (roleProblem
          ? 'I could not remove all of your event roles automatically. An admin will need to check them.\n\n'
          : '') +
        'Only an administrator can restore your participation.'
    });
  },
};