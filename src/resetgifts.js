const db = require('./database');

const confirmed = process.argv.includes('--confirm');

const state = db.prepare(`
  SELECT started_at, ends_at
  FROM event_state
  WHERE id = 1
`).get();

const eventRunning = Boolean(state && state.started_at && !state.ends_at);

const summary = db.prepare(`
  SELECT COUNT(*) AS members, COALESCE(SUM(gifts_received), 0) AS total
  FROM users
  WHERE gifts_received > 0
`).get();

console.log(`Members with gift counts: ${summary.members}`);
console.log(`Total gifts currently counted: ${summary.total}`);

if (eventRunning) {
  console.log('The event is still running. Run /event end in Discord first, then reset the counts.');
  process.exit(1);
}

if (!confirmed) {
  console.log('Nothing was reset. To reset the counts, run: node src/resetgifts.js --confirm');
  process.exit(0);
}

const result = db.prepare('UPDATE users SET gifts_received = 0').run();

console.log(`Gift counts reset for ${result.changes} member record(s). Gift history in gift_log is kept.`);

db.close();