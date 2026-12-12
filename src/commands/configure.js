const { SlashCommandBuilder, MessageFlags } = require('discord.js');

const config = require('../config');
const db = require('../database');
const { logEvent } = require('../logger');

const seniorIds = new Set(config.giftAllowedUserIds || []);

// Discord allows at most 25 choices per option.
const SETTING_KEYS = Object.keys(config.settings).slice(0, 25);

const saveOverride = db.prepare(`
  INSERT INTO config_overrides (key, value)
  VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

const deleteOverride = db.prepare('DELETE FROM config_overrides WHERE key = ?');

// Changing santaGifts also changes every active Santa's balance by the same difference,
// so a Santa keeps the gifts they already used.
const adjustActiveSantaGifts = db.prepare(`
  UPDATE santas
  SET gifts_left = MAX(0, gifts_left + ?)
  WHERE expires_at > ?
`);

function formatValue(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function parseValue(key, raw) {
  const current = config.settings[key];

  if (typeof current === 'boolean') {
    if (raw === 'true') return { value: true };
    if (raw === 'false') return { value: false };

    return { error: 'This setting must be `true` or `false`.' };
  }

  if (typeof current === 'string') {
    return { value: raw };
  }

  const number = Number(raw);

  if (raw === '' || !Number.isFinite(number) || number < 0) {
    return { error: 'This setting must be a number that is 0 or higher.' };
  }

  return { value: number };
}

function renderSettings() {
  const lines = Object.entries(config.settings).map(([key, value]) => {
    const changed = value !== config.defaultSettings[key];

    return `${key}: ${formatValue(value)}${changed ? '  (changed)' : ''}`;
  });

  let text = lines.join('\n');

  if (text.length > 1800) {
    text = `${text.slice(0, 1800)}\n...`;
  }

  return `⚙️ Current settings:\n\`\`\`\n${text}\n\`\`\``;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('View or change event settings. Senior members only.')
    .addStringOption(option => {
      option
        .setName('setting')
        .setDescription('The setting to view or change. Leave empty to view all settings.')
        .setRequired(false);

      if (SETTING_KEYS.length) {
        option.addChoices(...SETTING_KEYS.map(key => ({ name: key, value: key })));
      }

      return option;
    })
    .addStringOption(option =>
      option
        .setName('value')
        .setDescription('The new value. Type "default" to restore the original value.')
        .setRequired(false)
    ),

  async execute(interaction) {
    if (!seniorIds.has(interaction.user.id)) {
      return interaction.reply({
        content: 'Only senior members can change the event settings.',
        flags: MessageFlags.Ephemeral
      });
    }

    const key = interaction.options.getString('setting') ?? null;
    const raw = interaction.options.getString('value') ?? null;

    if (!key) {
      return interaction.reply({
        content: renderSettings(),
        flags: MessageFlags.Ephemeral
      });
    }

    if (!Object.prototype.hasOwnProperty.call(config.settings, key)) {
      return interaction.reply({
        content: `\`${key}\` is not a known setting.`,
        flags: MessageFlags.Ephemeral
      });
    }

    const previous = config.settings[key];

    if (raw === null) {
      return interaction.reply({
        content: `\`${key}\` is currently \`${formatValue(previous)}\`.`,
        flags: MessageFlags.Ephemeral
      });
    }

    const trimmed = raw.trim();
    let next;

    if (trimmed.toLowerCase() === 'default') {
      next = config.defaultSettings[key];
    } else {
      const parsed = parseValue(key, trimmed);

      if (parsed.error) {
        return interaction.reply({
          content: parsed.error,
          flags: MessageFlags.Ephemeral
        });
      }

      next = parsed.value;
    }

    try {
      if (next === config.defaultSettings[key]) {
        deleteOverride.run(key);
      } else {
        saveOverride.run(key, JSON.stringify(next));
      }
    } catch (error) {
      console.error(`Could not save ${key} to the database:`, error);

      return interaction.reply({
        content: '❌ The setting could not be saved. Check the terminal for details.',
        flags: MessageFlags.Ephemeral
      });
    }

    config.settings[key] = next;

    let adjusted = 0;

    if (key === 'santaGifts') {
      const delta = Number(next) - Number(previous);

      if (delta !== 0) {
        adjusted = adjustActiveSantaGifts.run(delta, Date.now()).changes;
      }
    }

    logEvent(
      `⚙️ ${interaction.user} changed \`${key}\` from \`${formatValue(previous)}\` to \`${formatValue(next)}\`.`
    );

    return interaction.reply({
      content: `✅ \`${key}\` changed from \`${formatValue(previous)}\` to \`${formatValue(next)}\`. It applies right away and stays after restarts.${key === 'santaGifts' ? ` ${adjusted} active Santa(s) were adjusted by the difference.` : ''}`,
      flags: MessageFlags.Ephemeral
    });
  },
};