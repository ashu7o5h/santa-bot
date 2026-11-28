const { SlashCommandBuilder } = require('discord.js');

const db = require('../database');
const config = require('../config');
const { drawSantaGroup } = require('../santascheduler');
const { logEvent } = require('../logger');

async function stripRole(guild, roleId, userIds, reason) {
  let removed = 0;
  let failed = 0;

  if (!roleId) return { removed, failed };

  const role = guild.roles.cache.get(roleId);

  if (role) {
    for (const member of role.members.values()) userIds.add(member.id);
  }

  for (const userId of userIds) {
    try {
      const member = await guild.members.fetch(userId);

      if (!member.roles.cache.has(roleId)) continue;

      await member.roles.remove(roleId, reason);

      removed++;
    } catch (error) {
      if (error.code === 10007) continue;

      failed++;
      console.error(`Could not remove role from ${userId}:`, error);
    }
  }

  return { removed, failed };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('event')
    .setDescription('Manage the Santa vs Grinch event.')

    .addSubcommand(subcommand =>
      subcommand
        .setName('start')
        .setDescription('Start the event.')
    )

    .addSubcommand(subcommand =>
      subcommand
        .setName('pause')
        .setDescription('Pause the event.')
    )

    .addSubcommand(subcommand =>
      subcommand
        .setName('resume')
        .setDescription('Resume the event.')
    )

    .addSubcommand(subcommand =>
      subcommand
        .setName('end')
        .setDescription('End the event.')
    ),

  async execute(interaction) {
    if (!interaction.guild || interaction.guild.id !== config.guildId) {
      return interaction.reply({
        content: 'This command can only be used in the event server.',
        ephemeral: true
      });
    }

    const action = interaction.options.getSubcommand();

    const state = db.prepare(`
      SELECT paused, started_at, ends_at, paused_at
      FROM event_state
      WHERE id = 1
    `).get();

    const now = Date.now();

    if (action === 'start') {
      if (state.started_at && !state.ends_at) {
        return interaction.reply({
          content: 'The event is already running or paused.',
          ephemeral: true
        });
      }

      await interaction.deferReply();

      const oldGrinchIds = new Set(
        db.prepare('SELECT user_id FROM grinches').all().map(row => row.user_id)
      );

      db.prepare('DELETE FROM grinches').run();

     

      await stripRole(
        interaction.guild,
        config.roles.grinch,
        oldGrinchIds,
        'Santa vs Grinch event reset'
      );

      const startedAt = Date.now();

      db.prepare(`
        UPDATE event_state
        SET paused = 0,
            started_at = ?,
            ends_at = NULL,
            paused_at = NULL,
            total_paused_seconds = 0,
            next_santa_draw_at = ?,
            previous_santa_ids = '[]'
        WHERE id = 1
      `).run(startedAt, startedAt);

     logEvent(`🎄 The Santa vs Grinch event was started by ${interaction.user}.`);

      const roleWarning = config.roles.grinch
        ? ''
        : '\n⚠️ The Grinch role is not configured, so no Grinch can be selected.';

      await interaction.editReply(
        '🎄 **The Santa vs Grinch event has officially started!**\n🎅 Selecting the first Santas and the original Grinch now...' +
        roleWarning
      );

      await drawSantaGroup(interaction.client);

      return;
    }

    if (!state.started_at || state.ends_at) {
      return interaction.reply({
        content: 'The event has not started or has already ended.',
        ephemeral: true
      });
    }

    if (action === 'pause') {
      if (state.paused) {
        return interaction.reply({
          content: 'The event is already paused.',
          ephemeral: true
        });
      }

      db.prepare(`
        UPDATE event_state
        SET paused = 1,
            paused_at = ?
        WHERE id = 1
      `).run(now);

      logEvent(`⏸️ The event was paused by ${interaction.user}. Santa and Grinch timers are frozen.`);

      return interaction.reply(
        '⏸️ **The Santa vs Grinch event has been paused.** Santa and Grinch timers are frozen too.'
      );
    }

    if (action === 'resume') {
      if (!state.paused) {
        return interaction.reply({
          content: 'The event is not paused.',
          ephemeral: true
        });
      }

      const pausedMs = state.paused_at
        ? now - state.paused_at
        : 0;

      const pausedSeconds = Math.floor(pausedMs / 1000);
      const pauseStart = state.paused_at || now;

      const resumeTransaction = db.transaction(() => {
        db.prepare(`
          UPDATE event_state
          SET paused = 0,
              paused_at = NULL,
              total_paused_seconds = total_paused_seconds + ?,
              next_santa_draw_at = CASE
                WHEN next_santa_draw_at IS NOT NULL
                THEN next_santa_draw_at + ?
                ELSE NULL
              END
          WHERE id = 1
        `).run(pausedSeconds, pausedMs);

        db.prepare(`
          UPDATE santas
          SET expires_at = expires_at + ?
          WHERE expires_at > ?
        `).run(pausedMs, pauseStart);

        db.prepare(`
          UPDATE grinches
          SET expires_at = CASE
                WHEN expires_at > ? THEN expires_at + ?
                ELSE expires_at
              END,
              immune_until = CASE
                WHEN immune_until IS NOT NULL AND immune_until > ?
                THEN immune_until + ?
                ELSE immune_until
              END,
              last_spread_at = CASE
                WHEN last_spread_at IS NOT NULL
                THEN last_spread_at + ?
                ELSE NULL
              END
        `).run(pauseStart, pausedMs, pauseStart, pausedMs, pausedMs);
      });

      resumeTransaction();

      const pausedMinutes = Math.max(1, Math.round(pausedMs / 60000));

      logEvent(
        `▶️ The event was resumed by ${interaction.user} after about ${pausedMinutes} minute(s). ` +
        `Santa and Grinch timers were extended by the same amount.`
      );

      return interaction.reply(
        '▶️ **The Santa vs Grinch event has resumed!** Santa and Grinch timers have continued.'
      );
    }

    if (action === 'end') {
      const snapshot = db.transaction(() => {
        const current = db.prepare(`
          SELECT started_at, ends_at
          FROM event_state
          WHERE id = 1
        `).get();

        if (!current.started_at || current.ends_at) return null;

        const santaIds = new Set(
          db.prepare('SELECT DISTINCT user_id FROM santas').all().map(row => row.user_id)
        );

        const grinchIds = new Set(
          db.prepare('SELECT DISTINCT user_id FROM grinches').all().map(row => row.user_id)
        );

        db.prepare(`
          UPDATE event_state
          SET paused = 0,
              paused_at = NULL,
              ends_at = ?,
              next_santa_draw_at = NULL,
              previous_santa_ids = '[]'
          WHERE id = 1
        `).run(now);

        db.prepare('DELETE FROM santas').run();
        db.prepare('DELETE FROM grinches').run();

        return { santaIds, grinchIds };
      })();

      if (!snapshot) {
        return interaction.reply({
          content: 'The event has already ended.',
          ephemeral: true
        });
      }

      await interaction.deferReply();

      try {
        const santaResult = await stripRole(
          interaction.guild,
          config.roles.santa,
          snapshot.santaIds,
          'Santa vs Grinch event ended'
        );

        const grinchResult = await stripRole(
          interaction.guild,
          config.roles.grinch,
          snapshot.grinchIds,
          'Santa vs Grinch event ended'
        );

          logEvent(
          `🏁 The event was ended by ${interaction.user}. ` +
          `Santa roles removed: ${santaResult.removed} (failed: ${santaResult.failed}). ` +
          `Grinch roles removed: ${grinchResult.removed} (failed: ${grinchResult.failed}).`
        );

        return interaction.editReply(
          `🏁 **The Santa vs Grinch event has officially ended!**\n\n` +
          `Santa roles removed: **${santaResult.removed}**\n` +
          `Failed Santa role removals: **${santaResult.failed}**\n` +
          `Grinch roles removed: **${grinchResult.removed}**\n` +
          `Failed Grinch role removals: **${grinchResult.failed}**`
        );
      } catch (error) {
        console.error('Could not finish removing event roles:', error);

        logEvent(`⚠️ The event was ended by ${interaction.user}, but some roles could not be cleaned up.`);

        return interaction.editReply(
          'The event has ended, but some roles could not be cleaned up. Check the terminal.'
        );
      }
    }
  }
};