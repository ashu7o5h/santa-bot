const config = require('./config');
const db = require('./database');
const { rotateOriginalGrinch } = require('./grinch');
const { logEvent } = require('./logger');

let drawInProgress = false;
function activityCutoffDay() {
  return new Date(Date.now() - (Math.max(1, config.numberSetting('santaActiveWindowDays')) - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const getLiveState = db.prepare(`
  SELECT paused, started_at, ends_at
  FROM event_state
  WHERE id = 1
`);

const isActiveSantaNow = db.prepare(`
  SELECT 1
  FROM santas
  WHERE user_id = ?
    AND expires_at > ?
  LIMIT 1
`);

const isActiveGrinchNow = db.prepare(`
  SELECT 1
  FROM grinches
  WHERE user_id = ?
    AND expires_at > ?
  LIMIT 1
`);

const hasActiveSanta = db.prepare(`
  SELECT 1
  FROM santas
  WHERE user_id = ?
    AND expires_at > ?
  LIMIT 1
`);

const insertSanta = db.prepare(`
  INSERT INTO santas (
    user_id,
    expires_at,
    gifts_left,
    santa_type,
    shared_by,
    created_at
  )
  VALUES (?, ?, ?, 'original', NULL, ?)
`);

const saveDrawResult = db.prepare(`
  UPDATE event_state
  SET previous_santa_ids = ?,
      next_santa_draw_at = ?
  WHERE id = 1
`);

function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }

  return array;
}

function isEventRunning(state) {
  return Boolean(state && state.started_at && !state.ends_at && !state.paused);
}

async function removeSantaRoleIfInactive(guild, userId) {
  if (hasActiveSanta.get(userId, Date.now())) return false;

  try {
    const member = await guild.members.fetch(userId);

    if (member.roles.cache.has(config.roles.santa)) {
      await member.roles.remove(
        config.roles.santa,
        'Santa term expired'
      );
    }
  } catch (error) {
    console.error(`Could not remove Santa role from ${userId}:`, error);
  }

  return true;
}

async function removeNewSantaRole(member, reason) {
  try {
    if (member.roles.cache.has(config.roles.santa)) {
      await member.roles.remove(config.roles.santa, reason);
    }
  } catch (error) {
    console.error(`Could not remove Santa role from ${member.id}:`, error);
  }
}

const endGrinchNow = db.prepare(`
  UPDATE grinches
  SET expires_at = ?,
      is_original = 0
  WHERE user_id = ?
    AND expires_at > ?
`);

const saveSelection = db.transaction((candidates, expiresAt, preexisting) => {
  const live = getLiveState.get();

  if (!isEventRunning(live)) {
    return { aborted: true, kept: [], skipped: candidates };
  }

  const current = Date.now();
  const kept = [];
  const skipped = [];

    for (const member of candidates) {
    if (isActiveSantaNow.get(member.id, current)) {
      skipped.push(member);
    } else {
      endGrinchNow.run(current, member.id, current);
      kept.push(member);
    }
  }

  for (const member of kept) {
    insertSanta.run(
      member.id,
      expiresAt,
      config.numberSetting('santaGifts'),
      current
    );
  }

    saveDrawResult.run(
    JSON.stringify(kept.map(member => member.id)),
    kept.length > 0 ? expiresAt : current + 5 * 60 * 1000
  );

  return { aborted: false, kept, skipped };
});

async function drawSantaGroup(client) {
  if (drawInProgress) return;

  drawInProgress = true;

  try {
    const state = db.prepare(`
      SELECT *
      FROM event_state
      WHERE id = 1
    `).get();

    if (!isEventRunning(state)) {
      return;
    }

    const now = Date.now();

    const expiredRecords = db.prepare(`
      SELECT DISTINCT user_id
      FROM santas
      WHERE expires_at <= ?
    `).all(now);

    db.prepare(`
      DELETE FROM santas
      WHERE expires_at <= ?
    `).run(now);

    const guild = client.guilds.cache.get(config.guildId)
      || await client.guilds.fetch(config.guildId);

    for (const record of expiredRecords) {
      const ended = await removeSantaRoleIfInactive(guild, record.user_id);

      if (ended) {
        logEvent(`⌛ Santa term ended for <@${record.user_id}>. Their Santa role was removed.`);
      }
    }

    if (state.next_santa_draw_at && now < state.next_santa_draw_at) {
      return;
    }

    if (!config.roles.santa) {
      throw new Error('Santa role ID is missing in .env');
    }

    let previousIds = [];

    try {
      previousIds = JSON.parse(state.previous_santa_ids || '[]');
    } catch {
      previousIds = [];
    }

    // At least one Santa is always kept, so the event never runs with none.
    const maxActive = Math.max(1, Math.floor(config.numberSetting('santaMaxActive')));

    const activeRecords = db.prepare(`
      SELECT user_id, expires_at
      FROM santas
      WHERE expires_at > ?
    `).all(now);

    const activeSantaIds = new Set(
      activeRecords.map(record => record.user_id)
    );

    const availableSlots = maxActive - activeRecords.length;

    if (availableSlots <= 0) {
      const nextExpiry = Math.min(
        ...activeRecords.map(record => record.expires_at)
      );

      db.prepare(`
        UPDATE event_state
        SET next_santa_draw_at = ?
        WHERE id = 1
      `).run(nextExpiry);

      console.log('Santa selection delayed because all Santa slots are occupied.');
      return;
    }

        const participants = db.prepare(`
      SELECT d.user_id
      FROM daily_activity d
      LEFT JOIN users u ON u.user_id = d.user_id
      WHERE d.day >= ?
        AND COALESCE(u.opted_out, 0) = 0
      GROUP BY d.user_id
      ORDER BY SUM(d.msg_count) DESC
      LIMIT ?
    `).all(
      activityCutoffDay(),
      Math.max(1, config.numberSetting('santaActivePoolSize'))
    );

    const activeGrinches = new Set(
      db.prepare(`
        SELECT user_id
        FROM grinches
        WHERE expires_at > ?
      `).all(now).map(record => record.user_id)
    );

    shuffle(participants);

    const selected = [];
    const previousSet = new Set(previousIds);

    for (const participant of participants) {
      if (selected.length >= availableSlots) break;

      const userId = participant.user_id;

      if (activeSantaIds.has(userId)) continue;

      if (previousSet.has(userId) && Math.random() >= 0.5) {
        continue;
      }

      const member = await guild.members.fetch(userId).catch(() => null);

      if (!member || member.user.bot) continue;

      if (
        config.roles.staff &&
        member.roles.cache.has(config.roles.staff)
      ) {
        continue;
      }

      selected.push(member);
    }

    const duration =
      config.numberSetting('santaDurationHours') * 60 * 60 * 1000;

    const expiresAt = now + duration;
    const successful = [];
    const preexisting = new Set();

    for (const member of selected) {
      try {
        if (member.roles.cache.has(config.roles.santa)) {
          preexisting.add(member.id);
        } else {
          await member.roles.add(
            config.roles.santa,
            'Selected as a Santa for the event'
          );
        }

        successful.push(member);
      } catch (error) {
        console.error(
          `Could not assign Santa role to ${member.user.tag}:`,
          error
        );
      }
    }

    const result = saveSelection(successful, expiresAt, preexisting);

    for (const member of result.skipped) {
      if (!preexisting.has(member.id)) {
        await removeNewSantaRole(
          member,
          'Santa draw skipped: already a Santa or Grinch, or event paused or ended'
        );
      }

      logEvent(`⚠️ Santa draw skipped <@${member.id}>. They were already a Santa or Grinch, or the event changed during the draw.`);
    }

    if (result.aborted) {
      console.log('Santa selection cancelled because the event was paused or ended during the draw.');
      logEvent('⚠️ A Santa draw was cancelled because the event was paused or ended while it ran.');
      return;
    }

    for (const member of result.kept) {
      logEvent(`🎅 <@${member.id}> was selected as a Santa. Their term ends <t:${Math.floor(expiresAt / 1000)}:R>.`);
    }

    console.log(
      `Santa selection complete: ${result.kept.length} new Santas selected.`
    );

    logEvent(
      `🎅 Santa draw complete: ${result.kept.length} new Santa(s). Next draw <t:${Math.floor(expiresAt / 1000)}:R>.`
    );

        if (isEventRunning(getLiveState.get())) {
      await rotateOriginalGrinch(client, result.kept.length > 0 ? expiresAt : Date.now() + 5 * 60 * 1000);
    }
    
    return result.kept.length;

  } catch (error) {
    console.error('Santa selection failed:', error);
    logEvent('⚠️ The Santa draw failed. Check the terminal for details.');
  } finally {
    drawInProgress = false;
  }
}

function startSantaScheduler(client) {
  console.log('Santa scheduler started.');

  drawSantaGroup(client);

  setInterval(() => {
    drawSantaGroup(client);
  }, 30 * 1000);
}

module.exports = {
  drawSantaGroup,
  startSantaScheduler
};