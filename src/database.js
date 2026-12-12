const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');

const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, 'event.db'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    msg_count INTEGER NOT NULL DEFAULT 0,
    gifts_received INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER,
    opted_out INTEGER NOT NULL DEFAULT 0,
    last_counted_at INTEGER,
    last_message_hash TEXT
  );

  CREATE TABLE IF NOT EXISTS santas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    gifts_left INTEGER NOT NULL,
    santa_type TEXT NOT NULL CHECK (santa_type IN ('original', 'shared')),
    shared_by TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS grinches (
    user_id TEXT PRIMARY KEY,
    is_original INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    last_spread_at INTEGER,
    immune_until INTEGER
  );

  CREATE TABLE IF NOT EXISTS gift_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    giver_id TEXT NOT NULL,
    receiver_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    interaction_id TEXT UNIQUE
  );

  CREATE TABLE IF NOT EXISTS event_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    paused INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    ends_at INTEGER,
    total_paused_seconds INTEGER NOT NULL DEFAULT 0
  );

  INSERT OR IGNORE INTO event_state (id, paused) VALUES (1, 0);

  CREATE TABLE IF NOT EXISTS eligibility_scan (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    guild_id TEXT NOT NULL,
    scanned_at INTEGER NOT NULL,
    total_messages INTEGER NOT NULL DEFAULT 0,
    eligible_count INTEGER NOT NULL DEFAULT 0,
    skipped_channels INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS participants (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    registered_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS idx_users_msg_count
    ON users(msg_count DESC);

  CREATE INDEX IF NOT EXISTS idx_santas_expiry
    ON santas(expires_at);

  CREATE INDEX IF NOT EXISTS idx_grinches_expiry
    ON grinches(expires_at);

  CREATE INDEX IF NOT EXISTS idx_gift_log_giver
    ON gift_log(giver_id);
`);

const eventColumns = db.prepare('PRAGMA table_info(event_state)').all();

if (!eventColumns.some(column => column.name === 'paused_at')) {
  db.exec('ALTER TABLE event_state ADD COLUMN paused_at INTEGER');
}

if (!eventColumns.some(column => column.name === 'next_santa_draw_at')) {
  db.exec('ALTER TABLE event_state ADD COLUMN next_santa_draw_at INTEGER');
}

if (!eventColumns.some(column => column.name === 'previous_santa_ids')) {
  db.exec("ALTER TABLE event_state ADD COLUMN previous_santa_ids TEXT NOT NULL DEFAULT '[]'");
}

const giftLogColumns = db.prepare('PRAGMA table_info(gift_log)').all();

if (!giftLogColumns.some(column => column.name === 'santa_id')) {
  db.exec('ALTER TABLE gift_log ADD COLUMN santa_id INTEGER');
}

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_gift_log_santa_receiver
    ON gift_log(santa_id, receiver_id);
`);

// Store live message counts separately from historical counts.
const userColumns = db.prepare('PRAGMA table_info(users)').all();

if (!userColumns.some(column => column.name === 'live_msg_count')) {
  db.exec(`
    ALTER TABLE users
    ADD COLUMN live_msg_count INTEGER NOT NULL DEFAULT 0
  `);
}

if (!userColumns.some(column => column.name === 'manual_participant')) {
  db.exec('ALTER TABLE users ADD COLUMN manual_participant INTEGER NOT NULL DEFAULT 0');
}

if (!userColumns.some(column => column.name === 'last_healed_at')) {
  db.exec('ALTER TABLE users ADD COLUMN last_healed_at INTEGER');
}

// Track whether the initial historical scan has completed.
db.exec(`
  CREATE TABLE IF NOT EXISTS count_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    guild_id TEXT NOT NULL,
    baseline_started_at INTEGER NOT NULL,
    completed_at INTEGER,
    is_complete INTEGER NOT NULL DEFAULT 0
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS historical_counts (
    user_id TEXT PRIMARY KEY,
    msg_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS count_scan_channels (
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    last_message_id TEXT,
    completed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, channel_id)
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS daily_activity (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    msg_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
  );

  CREATE INDEX IF NOT EXISTS idx_daily_activity_day
    ON daily_activity(day);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS infection_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    infector_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_infection_log_infector
    ON infection_log(infector_id);

  CREATE TABLE IF NOT EXISTS heal_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    healer_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_heal_log_healer
    ON heal_log(healer_id);
`);

module.exports = db;