require('dotenv').config();

const required = ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID'];
for (const key of required) {
  if (!process.env[key]) throw new Error(`Missing ${key}. Copy .env.example to .env and fill it in.`);
}

function parseIdList(value) {
  return (value || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
}

const db = require('./database');

// Defaults below are the starting values. Changes made with /config are stored in
// the database (table config_overrides) and override these on every start.
const settings = {
  santaEligibilityMessages: 500,
  santaMaxActive: 10,
  santaActivePoolSize: 30,
  santaActiveWindowDays: 7,
  santaDurationHours: 24,
  santaGifts: 20,
  giftCooldownMinutes: 5,
  maxGiftsPerRecipient: 5,
  grinchDurationHours: 24,
  grinchCooldownMinutes: 15,
  newGrinchGraceMinutes: 10,
  grinchImmunityHours: 1,
  maxGrinchPercent: 80,
  healCooldownMinutes: 15,
  healImmunityMinutes: 20,
  messageCountGapSeconds: 10,
  minimumMessageLength: 5,
};

const defaultSettings = { ...settings };

// Current numeric value of a setting. A saved 0 is a real value and is kept.
// The config.js default is used only when the value is not a number of 0 or more.
function numberSetting(key) {
  const value = Number(settings[key]);

  return Number.isFinite(value) && value >= 0 ? value : defaultSettings[key];
}

function applyOverrides() {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS config_overrides (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);

    const rows = db.prepare('SELECT key, value FROM config_overrides').all();

    for (const row of rows) {
      if (!Object.prototype.hasOwnProperty.call(settings, row.key)) continue;

      settings[row.key] = JSON.parse(row.value);
    }
  } catch (error) {
    console.error('Could not load saved setting changes from the database:', error);
  }
}

applyOverrides();

module.exports = {
  token: process.env.DISCORD_TOKEN,
  clientId: process.env.CLIENT_ID,
  guildId: process.env.GUILD_ID,
  roles: {
    santa: process.env.SANTA_ROLE_ID || null,
    grinch: process.env.GRINCH_ROLE_ID || null,
    optOut: process.env.OPT_OUT_ROLE_ID || null,
    staff: process.env.STAFF_ROLE_ID || null,
  },
  eventLogChannelId: process.env.EVENT_LOG_CHANNEL_ID || null,
  giftAllowedUserIds: parseIdList(process.env.SENIOR_USER_IDS),
  settings,
  defaultSettings,
  numberSetting,
};