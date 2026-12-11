const config = require('./config');
const db = require('./database');
const { logEvent } = require('./logger');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const ORIGINAL_GRACE_MS = 2 * MINUTE_MS;

function durationMs() {
  return (Number(config.settings.grinchDurationHours) || 24) * HOUR_MS;
}
function cooldownMs() {
  return (Number(config.settings.grinchCooldownMinutes) || 20) * MINUTE_MS;
}
function immunityMs() {
  return (Number(config.settings.grinchImmunityHours) || 1) * HOUR_MS;
}
const FOREVER_MS = 4102444800000;
function maxPercent() {
  return Number(config.settings.maxGrinchPercent) || 30;
}

let maintaining = false;
let memberPoolSize = 0;

const getState = db.prepare(`
  SELECT paused, started_at, ends_at
  FROM event_state
  WHERE id = 1
`);

const countActive = db.prepare(`
  SELECT COUNT(*) AS total
  FROM grinches
  WHERE expires_at > ?
`);

const getGrinch = db.prepare(`
  SELECT user_id, is_original, expires_at, last_spread_at, immune_until
  FROM grinches
  WHERE user_id = ?
`);

const getLatestInfection = db.prepare(`
  SELECT MAX(created_at) AS infected_at
  FROM infection_log
  WHERE target_id = ?
`);

// Read live from config.settings so /config changes apply without a restart.
function newGrinchGraceMs() {
  const minutes = Number(config.settings.newGrinchGraceMinutes);

  return (Number.isFinite(minutes) && minutes >= 0 ? minutes : 10) * MINUTE_MS;
}

const getOptedOut = db.prepare(`
  SELECT opted_out
  FROM users
  WHERE user_id = ?
`);

const getOptedOutIds = db.prepare(`
  SELECT user_id
  FROM users
  WHERE opted_out = 1
`);

const getActiveSantaIds = db.prepare(`
  SELECT user_id
  FROM santas
  WHERE expires_at > ?
`);

const getBlockedGrinchIds = db.prepare(`
  SELECT user_id
  FROM grinches
  WHERE expires_at > ?
    OR (immune_until IS NOT NULL AND immune_until > ?)
`);

const isActiveSanta = db.prepare(`
  SELECT 1
  FROM santas
  WHERE user_id = ?
    AND expires_at > ?
  LIMIT 1
`);

const upsertGrinch = db.prepare(`
  INSERT INTO grinches (user_id, is_original, expires_at, last_spread_at, immune_until)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(user_id) DO UPDATE SET
    is_original = excluded.is_original,
    expires_at = excluded.expires_at,
    last_spread_at = excluded.last_spread_at,
    immune_until = excluded.immune_until
`);

const setLastSpread = db.prepare(`
  UPDATE grinches
  SET last_spread_at = ?
  WHERE user_id = ?
`);

const restoreLastSpread = db.prepare(`
  UPDATE grinches
  SET last_spread_at = ?
  WHERE user_id = ?
    AND last_spread_at = ?
`);

const deleteReservation = db.prepare(`
  DELETE FROM grinches
  WHERE user_id = ?
    AND is_original = ?
    AND expires_at = ?
`);

const purgeExpiredInfections = db.prepare(`
  DELETE FROM grinches
  WHERE is_original = 0
    AND expires_at <= ?
    AND (immune_until IS NULL OR immune_until <= ?)
`);

const deleteRetiredOriginals = db.prepare(`
  DELETE FROM grinches
  WHERE is_original = 1
    AND expires_at <= ?
    AND (immune_until IS NULL OR immune_until <= ?)
`);

const flipRetiredOriginals = db.prepare(`
  UPDATE grinches
  SET is_original = 0
  WHERE is_original = 1
    AND expires_at <= ?
`);

const getRetiringOriginals = db.prepare(`
  SELECT user_id
  FROM grinches
  WHERE is_original = 1
    AND expires_at <= ?
`);

const getRoleRows = db.prepare(`
  SELECT user_id
  FROM grinches
  WHERE expires_at > ?
    OR is_original = 1
`);

const hasActiveOriginal = db.prepare(`
  SELECT 1
  FROM grinches
  WHERE is_original = 1
    AND expires_at > ?
  LIMIT 1
`);

function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }

  return array;
}

function getCap() {
  return Math.max(1, Math.floor((memberPoolSize * maxPercent()) / 100));
}

function refreshPoolSize(guild) {
  let count = 0;

  for (const member of guild.members.cache.values()) {
    if (member.user.bot) continue;
    if (config.roles.staff && member.roles.cache.has(config.roles.staff)) continue;

    count++;
  }

  memberPoolSize = count;
}

async function getGuild(client) {
  return client.guilds.cache.get(config.guildId)
    || client.guilds.fetch(config.guildId);
}

const reserveInfectionTx = db.transaction((infectorId, targetId, now, targetProblem, senior) => {
  const state = getState.get();

  if (!state || !state.started_at) return { error: 'not_started' };
  if (state.ends_at) return { error: 'ended' };
  if (state.paused) return { error: 'paused' };

  const infector = getGrinch.get(infectorId) || { user_id: infectorId, last_spread_at: null, expires_at: 0 };

  if (!senior && infector.expires_at <= now) return { error: 'not_grinch' };

  if (!senior) {
    const latestInfection = getLatestInfection.get(infectorId)?.infected_at;
    const graceMs = newGrinchGraceMs();

    if (latestInfection && now < latestInfection + graceMs) {
      return {
        error: 'new_grinch_grace',
        readyAt: latestInfection + graceMs
      };
    }
  }

  if (!senior && infector.last_spread_at && now < infector.last_spread_at + cooldownMs()) {
    return { error: 'cooldown', readyAt: infector.last_spread_at + cooldownMs() };
  }

  if (targetProblem) return { error: targetProblem };

  const existing = getGrinch.get(targetId);

  if (existing && existing.expires_at > now) return { error: 'already_grinch' };

  if (existing && existing.immune_until && existing.immune_until > now) {
    return { error: 'immune' };
  }

  if (isActiveSanta.get(targetId, now)) return { error: 'target_santa' };

  const active = countActive.get(now).total;
  const cap = getCap();

  if (active + 1 > cap) return { error: 'cap', cap };

  const expiresAt = FOREVER_MS;

  upsertGrinch.run(targetId, 0, expiresAt, null, null);
  setLastSpread.run(now, infectorId);

  return {
    ok: true,
    now,
    expiresAt,
    previousLastSpread: infector.last_spread_at,
    active: active + 1,
    cap
  };
});

const rollbackInfectionTx = db.transaction((infectorId, targetId, expiresAt, now, previousLastSpread) => {
  deleteReservation.run(targetId, 0, expiresAt);
  restoreLastSpread.run(previousLastSpread, infectorId, now);
});

const reserveOriginalTx = db.transaction((userId, expiresAt, now) => {
  const state = getState.get();

  if (!state || !state.started_at || state.ends_at || state.paused) {
    return { error: 'event_closed' };
  }

  const existing = getGrinch.get(userId);

  if (existing && (
    existing.expires_at > now ||
    (existing.immune_until && existing.immune_until > now)
  )) {
    return { error: 'unavailable' };
  }

  if (isActiveSanta.get(userId, now)) return { error: 'unavailable' };

  const active = countActive.get(now).total;

  if (active + 1 > getCap()) return { error: 'cap' };

  upsertGrinch.run(userId, 1, expiresAt, null, expiresAt + immunityMs());

  return { ok: true };
});

const retireOriginalsTx = db.transaction((cutoff, now) => {
  deleteRetiredOriginals.run(cutoff, now);
  flipRetiredOriginals.run(cutoff);
});

function retireOriginals(cutoff, now) {
  const retiring = getRetiringOriginals.all(cutoff).map(row => row.user_id);

  retireOriginalsTx.immediate(cutoff, now);

  for (const userId of retiring) {
    logEvent(`👑 The original Grinch term ended for <@${userId}>.`);
  }
}

function reserveInfection(infectorId, targetId, targetProblem, senior = false) {
  if (!config.roles.grinch) return { error: 'no_role' };

  return reserveInfectionTx.immediate(infectorId, targetId, Date.now(), targetProblem, senior);
}

const registerInfectedTx = db.transaction((targetId, now) => {
  const row = db.prepare('SELECT opted_out FROM users WHERE user_id = ?').get(targetId);

  if (row && row.opted_out === 1) return;

  db.prepare(`
    INSERT INTO users (user_id, manual_participant)
    VALUES (?, 1)
    ON CONFLICT(user_id) DO UPDATE SET manual_participant = 1
  `).run(targetId);

  db.prepare(`
    INSERT INTO participants (guild_id, user_id, registered_at)
    VALUES (?, ?, ?)
    ON CONFLICT(guild_id, user_id) DO NOTHING
  `).run(config.guildId, targetId, now);
});

const logInfection = db.prepare(`
  INSERT INTO infection_log (infector_id, target_id, created_at)
  VALUES (?, ?, ?)
`);

// Written only after the Discord role has been given. The row's created_at is
// the timestamp that starts the target's 10-minute new-Grinch grace period.
const recordInfectionTx = db.transaction((infectorId, targetId, now) => {
  logInfection.run(infectorId, targetId, now);
  registerInfectedTx(targetId, now);
});

async function finishInfection(guild, reservation, infectorId, targetId) {
  try {
    const member = await guild.members.fetch(targetId);

    await member.roles.add(config.roles.grinch, 'Infected by a Grinch');
  } catch (error) {
    console.error(`Could not assign the Grinch role to ${targetId}:`, error);

    rollbackInfectionTx.immediate(
      infectorId,
      targetId,
      reservation.expiresAt,
      reservation.now,
      reservation.previousLastSpread
    );

    return { ok: false };
  }

  // The role is already on the member, so a logging failure must not roll back
  // the infection. It is reported in the terminal instead.
  try {
    recordInfectionTx(infectorId, targetId, Date.now());
  } catch (error) {
    console.error(`Infection of ${targetId} succeeded but could not be logged:`, error);
  }

  return { ok: true };
}

async function syncGrinchRoles(guild) {
  if (!config.roles.grinch) return;

  const role = guild.roles.cache.get(config.roles.grinch)
    || await guild.roles.fetch(config.roles.grinch).catch(() => null);

  if (!role) {
    console.error('Grinch role was not found in the server.');
    return;
  }

  const shouldHave = new Set(
    getRoleRows.all(Date.now()).map(row => row.user_id)
  );

  const holders = [...role.members.values()];
  const held = new Set(holders.map(member => member.id));

  for (const member of holders) {
    if (shouldHave.has(member.id)) continue;

    try {
      await member.roles.remove(role, 'Grinch term ended');

      logEvent(`👿 The Grinch role was removed from <@${member.id}> because their term ended.`);
    } catch (error) {
      console.error(`Could not remove the Grinch role from ${member.id}:`, error);
    }
  }

  for (const userId of shouldHave) {
    if (held.has(userId)) continue;

    const member = await guild.members.fetch(userId).catch(() => null);

    if (!member) continue;

    try {
      await member.roles.add(role, 'Grinch role synced with the event database');

      logEvent(`👿 The Grinch role was restored to <@${userId}> from the event database.`);
    } catch (error) {
      console.error(`Could not add the Grinch role to ${userId}:`, error);
    }
  }
}

async function drawOriginal(guild, expiresAt) {
  const now = Date.now();

  const busyIds = new Set([
    ...getActiveSantaIds.all(now).map(row => row.user_id),
    ...getBlockedGrinchIds.all(now, now).map(row => row.user_id)
  ]);

  const candidates = shuffle(
    [...guild.members.cache.values()].filter(member => {
      if (member.user.bot) return false;
      if (busyIds.has(member.id)) return false;
      if (config.roles.staff && member.roles.cache.has(config.roles.staff)) return false;

      return true;
    })
  );

  for (const member of candidates) {
    const reserved = reserveOriginalTx.immediate(member.id, expiresAt, Date.now());

    if (reserved.error === 'cap' || reserved.error === 'event_closed') return null;
    if (!reserved.ok) continue;

    try {
      await member.roles.add(config.roles.grinch, 'Selected as the original Grinch');

      return member;
    } catch (error) {
      console.error(`Could not assign the Grinch role to ${member.id}:`, error);

      deleteReservation.run(member.id, 1, expiresAt);
    }
  }

  return null;
}

async function rotateOriginalGrinch(client, expiresAt) {
  try {
    if (!config.roles.grinch) {
      console.error('Grinch role ID is missing in .env');
      logEvent('⚠️ The Grinch role ID is missing in .env, so no original Grinch can be selected.');
      return;
    }

    const guild = await getGuild(client);
    const now = Date.now();

    refreshPoolSize(guild);
    retireOriginals(now, now);

    if (!hasActiveOriginal.get(now)) {
      const member = await drawOriginal(guild, expiresAt);

      if (member) {
        logEvent(
          `👑 <@${member.id}> was selected as the original Grinch. Their term ends <t:${Math.floor(expiresAt / 1000)}:R>.`
        );
      } else {
        logEvent('⚠️ No original Grinch could be selected in this draw.');
      }
    }

    await syncGrinchRoles(guild);
  } catch (error) {
    console.error('Original Grinch rotation failed:', error);
    logEvent('⚠️ The original Grinch rotation failed. Check the terminal for details.');
  }
}

async function maintainGrinches(client) {
  if (maintaining) return;

  maintaining = true;

  try {
    const state = getState.get();

    if (!state || !state.started_at || state.ends_at || state.paused) return;
    if (!config.roles.grinch) return;

    const guild = await getGuild(client);
    const now = Date.now();

    refreshPoolSize(guild);
    purgeExpiredInfections.run(now, now);
    retireOriginals(now - ORIGINAL_GRACE_MS, now);

    await syncGrinchRoles(guild);
  } catch (error) {
    console.error('Grinch maintenance failed:', error);
  } finally {
    maintaining = false;
  }
}

async function startGrinchScheduler(client) {
  console.log('Grinch scheduler started.');

  try {
    const guild = await getGuild(client);

    await guild.members.fetch();

    refreshPoolSize(guild);
  } catch (error) {
    console.error('Could not load server members for the Grinch scheduler:', error);
  }

  await maintainGrinches(client);

  setInterval(() => {
    maintainGrinches(client);
  }, 30 * 1000);
}

module.exports = {
  reserveInfection,
  finishInfection,
  rotateOriginalGrinch,
  maintainGrinches,
  syncGrinchRoles,
  startGrinchScheduler
};