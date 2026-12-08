const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const db = require('../database');
const config = require('../config');
const { logEvent } = require('../logger');

const cooldownMs = (Number(config.settings.giftCooldownMinutes) || 5) * 60 * 1000;
const maxPerRecipient = Number(config.settings.maxGiftsPerRecipient) || 2;
const exemptIds = new Set(config.giftAllowedUserIds || []);

const getState = db.prepare(`
  SELECT paused, started_at, ends_at
  FROM event_state
  WHERE id = 1
`);

const getTerms = db.prepare(`
  SELECT id, expires_at, gifts_left
  FROM santas
  WHERE user_id = ?
  ORDER BY expires_at ASC
`);

const getLastGift = db.prepare(`
  SELECT MAX(created_at) AS last_at
  FROM gift_log
  WHERE giver_id = ?
    AND santa_id IS NOT NULL
`);

const countToRecipient = db.prepare(`
  SELECT COUNT(*) AS total
  FROM gift_log
  WHERE santa_id = ?
    AND receiver_id = ?
`);

const isActiveGrinch = db.prepare(`
  SELECT 1
  FROM grinches
  WHERE user_id = ?
    AND expires_at > ?
  LIMIT 1
`);

const deductGift = db.prepare(`
  UPDATE santas
  SET gifts_left = gifts_left - 1
  WHERE id = ?
    AND gifts_left > 0
    AND expires_at > ?
`);

const insertGift = db.prepare(`
  INSERT INTO gift_log (giver_id, receiver_id, created_at, interaction_id, santa_id)
  VALUES (?, ?, ?, ?, ?)
`);

const addReceived = db.prepare(`
  INSERT INTO users (user_id, gifts_received)
  VALUES (?, 1)
  ON CONFLICT(user_id) DO UPDATE SET
    gifts_received = gifts_received + 1
`);

const errorMessages = {
  not_started: () => 'The event has not started yet.',
  ended: () => 'The event has ended, so gifts can no longer be given.',
  paused: () => 'The event is paused right now. You can give gifts again once it resumes.',
  not_santa: () => 'Only active Santas can give gifts.',
  expired: () => 'Your Santa term has expired, so you can no longer give gifts.',
  no_gifts: () => 'You have no gifts left for this Santa term.',
  cooldown: result => `You need to wait before giving another gift. You can gift again <t:${Math.ceil(result.readyAt / 1000)}:R>.`,
  recipient_cap: () => `You have already given ${maxPerRecipient} gifts to that member during this Santa term. Choose someone else.`,
  grinch_recipient: () => 'Grinches cannot receive gifts right now. Choose someone else.',
  missing: () => 'That person is not a member of this server.',
  bot: () => 'You cannot give gifts to bots.',
  self: () => 'You cannot give a gift to yourself.'
};

const processGift = db.transaction((giverId, receiverId, interactionId, now, recipientProblem, exempt) => {
  const state = getState.get();

  if (!state || !state.started_at) return { error: 'not_started' };
  if (state.ends_at) return { error: 'ended' };
  if (state.paused) return { error: 'paused' };

  if (isActiveGrinch.get(receiverId, now)) return { error: 'grinch_recipient' };

  if (exempt) {
    if (recipientProblem) return { error: recipientProblem };

    insertGift.run(giverId, receiverId, now, interactionId, null);
    addReceived.run(receiverId);

    return { ok: true, exempt: true };
  }

  const terms = getTerms.all(giverId);

  if (terms.length === 0) return { error: 'not_santa' };

  const activeTerms = terms.filter(term => term.expires_at > now);

  if (activeTerms.length === 0) return { error: 'expired' };

  const termsWithGifts = activeTerms.filter(term => term.gifts_left > 0);

  if (termsWithGifts.length === 0) return { error: 'no_gifts' };

  const lastGift = getLastGift.get(giverId);

  if (lastGift && lastGift.last_at && now < lastGift.last_at + cooldownMs) {
    return { error: 'cooldown', readyAt: lastGift.last_at + cooldownMs };
  }

  const term = termsWithGifts.find(
    candidate => countToRecipient.get(candidate.id, receiverId).total < maxPerRecipient
  );

  if (!term) return { error: 'recipient_cap' };

  if (recipientProblem) return { error: recipientProblem };

  const deducted = deductGift.run(term.id, now);

  if (deducted.changes !== 1) return { error: 'no_gifts' };

  insertGift.run(giverId, receiverId, now, interactionId, term.id);
  addReceived.run(receiverId);

  return { ok: true, giftsLeft: term.gifts_left - 1, santaId: term.id };
});

module.exports = {
  data: new SlashCommandBuilder()
    .setName('gift')
    .setDescription('Give a gift to another member. Santas only.')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('The member who should receive the gift.')
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!interaction.guild || interaction.guild.id !== config.guildId) {
      return interaction.reply({
        content: 'This command can only be used in the event server.',
        flags: MessageFlags.Ephemeral
      });
    }

    const target = interaction.options.getUser('member', true);
    const member = interaction.options.getMember('member');
    const exempt = exemptIds.has(interaction.user.id);

    let recipientProblem = null;

    if (!member) {
      recipientProblem = 'missing';
    } else if (target.bot) {
      recipientProblem = 'bot';
    } else if (target.id === interaction.user.id && !exempt) {
      recipientProblem = 'self';
    }

    const now = Date.now();

    const result = processGift.immediate(
      interaction.user.id,
      target.id,
      interaction.id,
      now,
      recipientProblem,
      exempt
    );

    if (!result.ok) {
      const describe = errorMessages[result.error];

      return interaction.reply({
        content: describe ? describe(result) : 'That gift could not be sent.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (result.exempt) {
      logEvent(`🎁 ${interaction.user} gifted ${target} (senior, no limits applied).`);
    } else {
      logEvent(`🎁 ${interaction.user} gifted ${target} • Santa term #${result.santaId} • gifts left: ${result.giftsLeft}.`);
    }

    const details = result.exempt
      ? ''
      : `\nGifts left: **${result.giftsLeft}** • Next gift available <t:${Math.floor((now + cooldownMs) / 1000)}:R>`;

    return interaction.reply({
      content: `🎁 ${interaction.user} gave a gift to ${target}!${details}`,
      allowedMentions: { users: [target.id] }
    });
  },
};