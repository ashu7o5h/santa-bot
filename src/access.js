const config = require('./config');
const db = require('./database');

const specialIds = new Set(config.giftAllowedUserIds || []);

const RULES = {
  status: 'everyone',
  gifts: 'everyone',
  lb: 'everyone',
  optout: 'everyone',
  gift: 'santa',
  infect: 'grinch',
  appoint: 'special',
  removerole: 'special',
  event: 'special',
  addparticipant: 'special',
  heal: 'santa',
  condition: 'special',
};


const hasActiveSanta = db.prepare(`
  SELECT 1
  FROM santas
  WHERE user_id = ?
    AND expires_at > ?
  LIMIT 1
`);

const hasActiveGrinch = db.prepare(`
  SELECT 1
  FROM grinches
  WHERE user_id = ?
    AND expires_at > ?
  LIMIT 1
`);

function isAdmin(interaction) {
  return Boolean(interaction.memberPermissions?.has('Administrator'));
}

function isSpecial(interaction) {
  return specialIds.has(interaction.user.id);
}

function checkAccess(interaction) {
  const rule = RULES[interaction.commandName] || 'admin';
  const now = Date.now();

  if (rule === 'everyone') return null;

  if (rule === 'special') {
    return isSpecial(interaction)
      ? null
      : 'Only special users can use this command.';
  }

  if (rule === 'santa') {
    if (isSpecial(interaction)) return null;

    return hasActiveSanta.get(interaction.user.id, now)
      ? null
      : 'Only active Santas can use this command.';
  }

  if (rule === 'grinch') {
    return hasActiveGrinch.get(interaction.user.id, now)
      ? null
      : 'Only active Grinches can use this command.';
  }

  return isAdmin(interaction)
    ? null
    : 'Only admins can use this command.';
}

module.exports = {
  checkAccess
};