const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const config = require('../config');
const { reserveInfection, finishInfection } = require('../grinch');
const { logEvent } = require('../logger');

function cooldownMs() {
  return config.numberSetting('grinchCooldownMinutes') * 60 * 1000;
}
const seniorIds = new Set(config.giftAllowedUserIds || []);

// Text for the grace period. A value of 0 means there is no grace period.
function graceText() {
  const minutes = config.numberSetting('newGrinchGraceMinutes');

  return minutes > 0
    ? `cannot infect others for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
    : 'can infect others right away';
}

// Read at use time so /config changes apply without a restart.
function graceMinutes() {
  return config.numberSetting('newGrinchGraceMinutes');
}

const errorMessages = {
  no_role: () => 'The Grinch role has not been set up yet.',
  not_started: () => 'The event has not started yet.',
  ended: () => 'The event has ended.',
  paused: () => 'The event is paused right now. You can infect again once it resumes.',
  not_grinch: () => 'Only active Grinches can infect others.',
  cooldown: result => `Your next infection is ready <t:${Math.ceil(result.readyAt / 1000)}:R>.`,
  new_grinch_grace: result => `You were recently infected! You can start infecting others <t:${Math.ceil(result.readyAt / 1000)}:R>.`,
  missing: () => 'That person is not a member of this server.',
  bot: () => 'You cannot infect bots.',
  self: () => 'You cannot infect yourself.',
  staff: () => 'You cannot infect staff members.',
  already_grinch: () => 'That member is already a Grinch.',
  immune: () => 'That member is immune right now.',
  target_santa: () => 'You cannot infect an active Santa.',
  cap: result => `The Grinch population has reached its limit of ${result.cap}. Try again later.`
};

function hasRole(member, roleId) {
  if (!member || !roleId) return false;

  if (member.roles && member.roles.cache) {
    return member.roles.cache.has(roleId);
  }

  if (Array.isArray(member.roles)) {
    return member.roles.includes(roleId);
  }

  return false;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('infect')
    .setDescription('Infect another member with the Grinch. Grinches only.')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('The member you want to infect.')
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

    let targetProblem = null;

    if (!member) {
      targetProblem = 'missing';
    } else if (target.bot) {
      targetProblem = 'bot';
    } else if (target.id === interaction.user.id && !senior) {
      targetProblem = 'self';
    } else if (hasRole(member, config.roles.staff)) {
      targetProblem = 'staff';
    }

    const reservation = reserveInfection(interaction.user.id, target.id, targetProblem, senior);

    if (!reservation.ok) {
      const describe = errorMessages[reservation.error];

      return interaction.reply({
        content: describe ? describe(reservation) : 'That infection could not be started.',
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.deferReply();

    const result = await finishInfection(
      interaction.guild,
      reservation,
      interaction.user.id,
      target.id
    );

    if (!result.ok) {
      logEvent(
        `⚠️ ${interaction.user} could not infect ${target} because the Grinch role could not be given. ` +
        `The infection was undone and the cooldown was not used.`
      );

      return interaction.editReply({
        content: '❌ The infection could not be completed because of a Discord error. Your cooldown was not used, so you can try again.'
      });
    }

    logEvent(`🦠 ${interaction.user} infected ${target}. They ${graceText()}.`);

    const nextInfectionAt = Math.floor((reservation.now + cooldownMs()) / 1000);

    return interaction.editReply({
      content: `🦠 ${interaction.user} infected ${target} with the Grinch!\nThe newly infected member ${graceText()}.\nYour next infection is ready <t:${nextInfectionAt}:R>.`,
      allowedMentions: { users: [target.id] }
    });
  },
};