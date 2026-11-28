const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const config = require('../config');
const db = require('../database');
const { logEvent } = require('../logger');

const HOUR_MS = 60 * 60 * 1000;
const grinchDurationMs = (Number(config.settings.grinchDurationHours) || 24) * HOUR_MS;
const grinchImmunityMs = (Number(config.settings.grinchImmunityHours) || 1) * HOUR_MS;
const santaDurationMs = (Number(config.settings.santaDurationHours) || 24) * HOUR_MS;
const santaGifts = Number(config.settings.santaGifts) || 10;
const specialIds = new Set(config.giftAllowedUserIds || []);

const getState = db.prepare(`
  SELECT paused, started_at, ends_at, next_santa_draw_at
  FROM event_state
  WHERE id = 1
`);

const getActiveSantaRows = db.prepare(`
  SELECT id, user_id, expires_at, gifts_left, santa_type, shared_by, created_at
  FROM santas
  WHERE user_id = ?
    AND expires_at > ?
`);

const getActiveGrinchRow = db.prepare(`
  SELECT user_id, is_original, expires_at, last_spread_at, immune_until
  FROM grinches
  WHERE user_id = ?
    AND expires_at > ?
`);

const getGrinchRow = db.prepare(`
  SELECT user_id, is_original, expires_at, last_spread_at, immune_until
  FROM grinches
  WHERE user_id = ?
`);

const insertSanta = db.prepare(`
  INSERT INTO santas (user_id, expires_at, gifts_left, santa_type, shared_by, created_at)
  VALUES (?, ?, ?, 'original', NULL, ?)
  RETURNING id
`);

const restoreSantaRow = db.prepare(`
  INSERT INTO santas (id, user_id, expires_at, gifts_left, santa_type, shared_by, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const deleteSantaById = db.prepare(`
  DELETE FROM santas
  WHERE id = ?
`);

const deleteActiveSantaRows = db.prepare(`
  DELETE FROM santas
  WHERE user_id = ?
    AND expires_at > ?
`);

const deleteActiveGrinchRow = db.prepare(`
  DELETE FROM grinches
  WHERE user_id = ?
    AND expires_at > ?
`);

const upsertGrinch = db.prepare(`
  INSERT INTO grinches (user_id, is_original, expires_at, last_spread_at, immune_until)
  VALUES (?, 0, ?, NULL, ?)
  ON CONFLICT(user_id) DO UPDATE SET
    is_original = 0,
    expires_at = excluded.expires_at,
    last_spread_at = NULL,
    immune_until = excluded.immune_until
`);

const restoreGrinch = db.prepare(`
  INSERT OR REPLACE INTO grinches (user_id, is_original, expires_at, last_spread_at, immune_until)
  VALUES (?, ?, ?, ?, ?)
`);

const deleteGrinch = db.prepare(`
  DELETE FROM grinches
  WHERE user_id = ?
`);

const errorMessages = {
  not_started: () => 'The event has not started yet.',
  ended: () => 'The event has ended.',
  paused: () => 'The event is paused right now. Appointments are on hold until it resumes.',
  already_santa: () => 'That member is already an active Santa.',
  already_grinch: () => 'That member is already an active Grinch.'
};

const appointTx = db.transaction((type, userId, now) => {
  const state = getState.get();

  if (!state || !state.started_at) return { error: 'not_started' };
  if (state.ends_at) return { error: 'ended' };
  if (state.paused) return { error: 'paused' };

  const activeSantas = getActiveSantaRows.all(userId, now);
  const activeGrinch = getActiveGrinchRow.get(userId, now);
  const previousGrinch = getGrinchRow.get(userId);

  if (type === 'santa') {
    if (activeSantas.length > 0) return { error: 'already_santa' };

    let switchedFrom = null;

    if (activeGrinch) {
      deleteActiveGrinchRow.run(userId, now);
      switchedFrom = 'grinch';
    }

    const expiresAt = state.next_santa_draw_at && state.next_santa_draw_at > now
      ? state.next_santa_draw_at
      : now + santaDurationMs;

    const row = insertSanta.get(userId, expiresAt, santaGifts, now);

    return {
      ok: true,
      switchedFrom,
      expiresAt,
      rollback: () => {
        deleteSantaById.run(row.id);

        if (activeGrinch) {
          restoreGrinch.run(
            activeGrinch.user_id,
            activeGrinch.is_original,
            activeGrinch.expires_at,
            activeGrinch.last_spread_at,
            activeGrinch.immune_until
          );
        }
      }
    };
  }

  if (activeGrinch) return { error: 'already_grinch' };

  let switchedFrom = null;

  if (activeSantas.length > 0) {
    deleteActiveSantaRows.run(userId, now);
    switchedFrom = 'santa';
  }

  const expiresAt = now + grinchDurationMs;

  upsertGrinch.run(userId, expiresAt, expiresAt + grinchImmunityMs);

  return {
    ok: true,
    switchedFrom,
    expiresAt,
    rollback: () => {
      if (previousGrinch) {
        restoreGrinch.run(
          previousGrinch.user_id,
          previousGrinch.is_original,
          previousGrinch.expires_at,
          previousGrinch.last_spread_at,
          previousGrinch.immune_until
        );
      } else {
        deleteGrinch.run(userId);
      }

      for (const santa of activeSantas) {
        restoreSantaRow.run(
          santa.id,
          santa.user_id,
          santa.expires_at,
          santa.gifts_left,
          santa.santa_type,
          santa.shared_by,
          santa.created_at
        );
      }
    }
  };
});

module.exports = {
  data: new SlashCommandBuilder()
    .setName('appoint')
    .setDescription('Appoint a member as a Santa or Grinch. Special users only.')
    .addStringOption(option =>
      option
        .setName('type')
        .setDescription('Which role to give.')
        .setRequired(true)
        .addChoices(
          { name: 'Santa', value: 'santa' },
          { name: 'Grinch', value: 'grinch' }
        )
    )
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('The member to appoint.')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!specialIds.has(interaction.user.id)) {
      return interaction.reply({
        content: 'Only special users can appoint Santas and Grinches.',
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

    if (!member) {
      return interaction.reply({
        content: 'That person is not a member of this server.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (target.bot) {
      return interaction.reply({
        content: 'You cannot appoint bots.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (target.id === interaction.user.id) {
      return interaction.reply({
        content: 'You cannot appoint yourself.',
        flags: MessageFlags.Ephemeral
      });
    }

    const newRoleId = type === 'santa' ? config.roles.santa : config.roles.grinch;
    const newRoleName = type === 'santa' ? 'Santa' : 'Grinch';

    if (!newRoleId) {
      return interaction.reply({
        content: `The ${newRoleName} role is not set up in the bot's settings.`,
        flags: MessageFlags.Ephemeral
      });
    }

    const result = appointTx.immediate(type, target.id, Date.now());

    if (!result.ok) {
      const describe = errorMessages[result.error];

      return interaction.reply({
        content: describe ? describe(result) : 'That appointment could not be made.',
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.deferReply();

    try {
      await member.roles.add(
        newRoleId,
        `Appointed as a ${newRoleName} by a special user`
      );
    } catch (error) {
      console.error(`Could not assign the ${type} role to ${target.id}:`, error);

      db.transaction(() => result.rollback())();

      logEvent(
        `⚠️ ${interaction.user} tried to appoint ${target} as a ${newRoleName}, but the role could not be given. The change was undone.`
      );

      return interaction.editReply({
        content: '❌ The appointment could not be completed because the role could not be given. Check that the bot can manage that role.'
      });
    }

    let warning = '';

    const oldRoleId = result.switchedFrom === 'santa'
      ? config.roles.santa
      : result.switchedFrom === 'grinch'
        ? config.roles.grinch
        : null;

    if (oldRoleId && oldRoleId !== newRoleId) {
      try {
        await member.roles.remove(
          oldRoleId,
          `Switched to ${newRoleName} by a special user`
        );
      } catch (error) {
        console.error(`Could not remove the old role from ${target.id}:`, error);
        warning = '\n⚠️ Their old role could not be removed automatically. Please remove it manually.';

        logEvent(
          `⚠️ Could not remove the old ${result.switchedFrom === 'santa' ? 'Santa' : 'Grinch'} role from ${target} during an appointment by ${interaction.user}.`
        );
      }
    }

    const switchNote = result.switchedFrom
      ? ` (switched from ${result.switchedFrom === 'santa' ? 'Santa' : 'Grinch'})`
      : '';
    const label = type === 'santa' ? '🎅' : '👿';

    logEvent(
      `${label} ${interaction.user} appointed ${target} as a ${newRoleName}${switchNote}. ` +
      `Term ends <t:${Math.floor(result.expiresAt / 1000)}:R>.`
    );

    return interaction.editReply({
      content: `${label} ${type === 'santa' ? 'Santa' : 'Grinch'} appointment: ${interaction.user} made ${target} a ${newRoleName}${switchNote}!${warning}`,
      allowedMentions: { users: [target.id] }
    });
  },
};