const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');
const { logEvent } = require('../logger');

const MINUTE_MS = 60 * 1000;
function healCooldownMs() {
  return config.numberSetting('healCooldownMinutes') * MINUTE_MS;
}
function healImmunityMs() {
  return config.numberSetting('healImmunityMinutes') * MINUTE_MS;
}
const seniorIds = new Set(config.giftAllowedUserIds || []);

const getState = db.prepare(`
  SELECT paused, started_at, ends_at
  FROM event_state
  WHERE id = 1
`);

const getSantaRows = db.prepare(`
  SELECT id
  FROM santas
  WHERE user_id = ?
    AND expires_at > ?
  LIMIT 1
`);

const getLastHeal = db.prepare(`
  SELECT last_healed_at
  FROM users
  WHERE user_id = ?
`);

const getGrinchRow = db.prepare(`
  SELECT user_id, is_original, expires_at, last_spread_at, immune_until
  FROM grinches
  WHERE user_id = ?
`);

const endTerm = db.prepare(`
  UPDATE grinches
  SET expires_at = ?,
      immune_until = ?,
      is_original = 0
  WHERE user_id = ?
`);

const restoreGrinch = db.prepare(`
  INSERT OR REPLACE INTO grinches (user_id, is_original, expires_at, last_spread_at, immune_until)
  VALUES (?, ?, ?, ?, ?)
`);

const insertHealLog = db.prepare(`
  INSERT INTO heal_log (healer_id, target_id, created_at)
  VALUES (?, ?, ?)
`);

const deleteHealLog = db.prepare(`
  DELETE FROM heal_log
  WHERE id = ?
`);

const setLastHeal = db.prepare(`
  INSERT INTO users (user_id, last_healed_at)
  VALUES (?, ?)
  ON CONFLICT(user_id) DO UPDATE SET
    last_healed_at = excluded.last_healed_at
`);

const restoreLastHeal = db.prepare(`
  UPDATE users
  SET last_healed_at = ?
  WHERE user_id = ?
`);

const errorMessages = {
  not_started: () => 'The event has not started yet.',
  ended: () => 'The event has ended.',
  paused: () => 'The event is paused right now. Healing is on hold until it resumes.',
  not_santa: () => 'Only active Santas can heal infected Grinches.',
  cooldown: result => `Your heal is recharging. You can heal again <t:${Math.ceil(result.readyAt / 1000)}:R>.`,
  self: () => 'You cannot heal yourself.',
  bot: () => 'You cannot heal bots.',
  not_grinch: () => 'That member is not an infected Grinch.',
  original: () => 'The original Grinch cannot be healed.',
  expired: () => 'That Grinchs term has already ended.',
};

const healTx = db.transaction((healerId, targetId, now, senior) => {
  const state = getState.get();

  if (!state || !state.started_at) return { error: 'not_started' };
  if (state.ends_at) return { error: 'ended' };
  if (state.paused) return { error: 'paused' };

  if (!senior && !getSantaRows.get(healerId, now)) return { error: 'not_santa' };

  const lastHeal = getLastHeal.get(healerId);

  if (!senior && lastHeal && lastHeal.last_healed_at && now < lastHeal.last_healed_at + healCooldownMs()) {
    return { error: 'cooldown', readyAt: lastHeal.last_healed_at + healCooldownMs() };
  }

  const grinch = getGrinchRow.get(targetId);

  if (!grinch) return { error: 'not_grinch' };
  if (grinch.is_original) return { error: 'original' };
  if (grinch.expires_at <= now) return { error: 'expired' };

  const previous = grinch;
  const previousHeal = lastHeal ? lastHeal.last_healed_at : null;

  endTerm.run(now, now + healImmunityMs(), targetId);
  setLastHeal.run(healerId, now);

  const healLog = insertHealLog.run(healerId, targetId, now);

  return {
    ok: true,
    rollback: () => {
      deleteHealLog.run(healLog.lastInsertRowid);
      restoreGrinch.run(
        previous.user_id,
        previous.is_original,
        previous.expires_at,
        previous.last_spread_at,
        previous.immune_until
      );
      restoreLastHeal.run(previousHeal, healerId);
    }
  };
});

module.exports = {
  data: new SlashCommandBuilder()
    .setName('heal')
    .setDescription('Heal an infected Grinch. Santas only.')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('The infected Grinch to heal.')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!interaction.guild || interaction.guild.id !== config.guildId) {
      return interaction.reply({
        content: 'This command can only be used in the event server.',
        flags: MessageFlags.Ephemeral
      });
    }

    const senior = seniorIds.has(interaction.user.id);
    const target = interaction.options.getUser('member', true);
    const member = interaction.options.getMember('member');

    if (target.bot) {
      return interaction.reply({
        content: errorMessages.bot(),
        flags: MessageFlags.Ephemeral
      });
    }

    if (target.id === interaction.user.id && !senior) {
      return interaction.reply({
        content: errorMessages.self(),
        flags: MessageFlags.Ephemeral
      });
    }

    const now = Date.now();
    const result = healTx.immediate(interaction.user.id, target.id, now, senior);

    if (!result.ok) {
      const describe = errorMessages[result.error];

      return interaction.reply({
        content: describe ? describe(result) : 'That heal could not be done.',
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.deferReply();

    const roleId = config.roles.grinch;

    if (roleId && member && member.roles.cache.has(roleId)) {
      try {
        await member.roles.remove(roleId, `Healed by ${interaction.user.tag}`);
      } catch (error) {
        console.error(`Could not remove the Grinch role from ${target.id} during heal:`, error);

        db.transaction(() => result.rollback())();

        return interaction.editReply({
          content: '❌ The heal could not be completed because the Grinch role could not be removed. Check that the bot can manage that role. Your cooldown was not used.'
        });
      }
    }

    const immunityMinutes = config.numberSetting('healImmunityMinutes');
    const immunityText = immunityMinutes > 0
      ? `${immunityMinutes} minutes of immunity from reinfection`
      : 'no immunity from reinfection';

    logEvent(`💚 ${interaction.user} healed ${target}. Their Grinch term ended and they have ${immunityText}.`);

    return interaction.editReply({
      content: `💚 ${interaction.user} healed ${target}! Their Grinch term has ended. They now have ${immunityText}.`,
      allowedMentions: { users: [target.id] }
    });
  },
};