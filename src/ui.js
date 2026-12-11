const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags
} = require('discord.js');

const DISMISS_ID = 'ui:dismiss';

// How long a private-style reply from a prefix command stays in the channel.
const PRIVATE_REPLY_MS = 30 * 1000;

function dismissButton() {
  return new ButtonBuilder()
    .setCustomId(DISMISS_ID)
    .setLabel('Dismiss')
    .setStyle(ButtonStyle.Secondary);
}

// One row with optional buttons first and Dismiss last.
function dismissRow(...extraButtons) {
  return [new ActionRowBuilder().addComponents(...extraButtons, dismissButton())];
}

// Previous / Next / Dismiss row for paged messages. The custom ID is `${prefix}:page:<n>`.
function pagerRow(prefix, page, totalPages) {
  return dismissRow(
    new ButtonBuilder()
      .setCustomId(`${prefix}:page:${page - 1}`)
      .setLabel('◀ Previous')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(`${prefix}:page:${page + 1}`)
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

// Routes button clicks. Each button ID is handled in one place.
async function handleButton(client, interaction) {
  if (interaction.customId === DISMISS_ID) {
    return handleDismiss(interaction);
  }

  const match = interaction.customId.match(/^status:page:(\d+)$/);

  if (match) {
    const status = client.commands.get('status');

    if (status) return status.showPage(interaction, Number(match[1]));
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
    components: data.components ?? dismissRow(),
    allowedMentions: { users: [user.id] }
  });

  setTimeout(() => {
    sent.delete().catch(() => {});
  }, ms).unref?.();

  return sent;
}

module.exports = {
  DISMISS_ID,
  PRIVATE_REPLY_MS,
  dismissRow,
  pagerRow,
  handleButton,
  postTemporary
};