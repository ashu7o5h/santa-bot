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
  settings: {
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
    grinchImmunityHours: 1,
    maxGrinchPercent: 80,
    healCooldownMinutes: 15,
    healImmunityMinutes: 20,
    messageCountGapSeconds: 10,
    minimumMessageLength: 5,
  },
};