const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags
} = require('discord.js');

const config = require('./config');

const DISMISS_PREFIX = 'ui:dismiss:';

// How long a private-style reply from a prefix command stays in the channel.
const PRIVATE_REPLY_MS = 30 * 1000;

// Only the person who ran the command, or a senior member, may use these buttons.
function canUseButton(userId, ownerId) {
  return userId === ownerId || config.giftAllowedUserIds.includes(userId);
}

async function denyIfNotAllowed(interaction, ownerId) {
  if (canUseButton(interaction.user.id, ownerId)) return false;

  await interaction.reply({
    content: 'Only the person who ran this command, or a senior member, can use these buttons.',
    flags: MessageFlags.Ephemeral
  });

  return true;
}

function dismissButton(ownerId) {
  return new ButtonBuilder()
    .setCustomId(`${DISMISS_PREFIX}${ownerId}`)
    .setLabel('Dismiss')
    .setStyle(ButtonStyle.Secondary);
}

// One row with optional buttons first and Dismiss last.
function dismissRow(ownerId, ...extraButtons) {
  return [new ActionRowBuilder().addComponents(...extraButtons, dismissButton(ownerId))];
}

// Previous / Next / Dismiss row for paged messages. The custom ID is `${prefix}:page:<n>:<owner>`.
function pagerRow(prefix, page, totalPages, ownerId) {
  return dismissRow(
    ownerId,
    new ButtonBuilder()
      .setCustomId(`${prefix}:page:${page - 1}:${ownerId}`)
      .setLabel('◀ Previous')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(`${prefix}:page:${page + 1}:${ownerId}`)
      .setLabel('Next ▶')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(page >= totalPages)
  );
}

async function handleDismiss(interaction) {
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    // Ephemeral messages cannot be deleted by the bot, so they are cleared instead.
    return interaction.update({ content: '​', components: [], embeds: [] });
  }

  try {
    await interaction.message.delete();
  } catch {
    await interaction.update({ components: [] });
  }
}

// Routes button clicks. Each button ID carries the owner's user ID, which is checked on every click.
async function handleButton(client, interaction) {
  const id = interaction.customId;

  if (id.startsWith(DISMISS_PREFIX)) {
    const ownerId = id.slice(DISMISS_PREFIX.length);

    if (await denyIfNotAllowed(interaction, ownerId)) return;

    return handleDismiss(interaction);
  }

  const match = id.match(/^status:page:(\d+):(\d+)$/);

  if (match) {
    const ownerId = match[2];

    if (await denyIfNotAllowed(interaction, ownerId)) return;

    const status = client.commands.get('status');

    if (status) return status.showPage(interaction, Number(match[1]), ownerId);
  }

  const giftsMatch = id.match(/^gifts:page:(\d+):(\d+)$/);

  if (giftsMatch) {
    const ownerId = giftsMatch[2];

    if (await denyIfNotAllowed(interaction, ownerId)) return;

    const gifts = client.commands.get('gifts');

    if (gifts) return gifts.showPage(interaction, Number(giftsMatch[1]), ownerId);
  }
}

// Posts a message in the channel for one user, mentions them, and removes it after `ms`.
// Used where Discord's private replies are not available (prefix commands, long admin output).
async function postTemporary(channel, user, payload, ms = PRIVATE_REPLY_MS) {
  const data = typeof payload === 'string' ? { content: payload } : { ...payload };
  let content = data.content ? `${user} ${data.content}` : `${user}`;

  if (content.length > 2000) {
    content = content.slice(0, 1990) + '…';
  }

  const sent = await channel.send({
    ...data,
    content,
    components: data.components ?? dismissRow(user.id),
    allowedMentions: { users: [user.id] }
  });

  setTimeout(() => {
    sent.delete().catch(() => {});
  }, ms).unref?.();

  return sent;
}

module.exports = {
  PRIVATE_REPLY_MS,
  dismissRow,
  pagerRow,
  handleButton,
  postTemporary
};