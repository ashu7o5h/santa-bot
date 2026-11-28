const config = require('./config');
const db = require('./database');
const { logEvent } = require('./logger');

const endActiveSanta = db.prepare(`
  DELETE FROM santas
  WHERE user_id = ?
    AND expires_at > ?
`);

const endActiveGrinch = db.prepare(`
  UPDATE grinches
  SET expires_at = ?,
      is_original = 0
  WHERE user_id = ?
    AND expires_at > ?
`);

function endRoleRecords(type, userId, now) {
  if (type === 'santa') {
    return endActiveSanta.run(userId, now).changes;
  }

  return endActiveGrinch.run(now, userId, now).changes;
}

function handleRoleChange(oldMember, newMember) {
  if (!oldMember || !newMember || newMember.user?.bot) return;

  const now = Date.now();
  const userId = newMember.id;
  const mention = `<@${userId}>`;

  if (
    config.roles.santa &&
    oldMember.roles.cache.has(config.roles.santa) &&
    !newMember.roles.cache.has(config.roles.santa)
  ) {
    const changes = endRoleRecords('santa', userId, now);

    if (changes > 0) {
      logEvent(`🎅 Santa role was removed from ${mention}. Their Santa term was ended in the database.`);
    }
  }

  if (
    config.roles.grinch &&
    oldMember.roles.cache.has(config.roles.grinch) &&
    !newMember.roles.cache.has(config.roles.grinch)
  ) {
    const changes = endRoleRecords('grinch', userId, now);

    if (changes > 0) {
      logEvent(`👿 Grinch role was removed from ${mention}. Their Grinch term was ended in the database. Immunity still applies if they had it.`);
    }
  }
}

module.exports = {
  endRoleRecords,
  handleRoleChange
};