const config = require('./config');
const db = require('./database');

const confirmed = process.argv.includes('--confirm');
const channelId = config.eventLogChannelId;
const pattern = /💚 <@!?(\d+)> healed <@!?(\d+)>/;
const WINDOW_MS = 120000;

if (!channelId) {
  console.log('EVENT_LOG_CHANNEL_ID is not set. Nothing was read.');
  process.exit(1);
}

async function fetchPage(before) {
  const url = new URL(`https://discord.com/api/v10/channels/${channelId}/messages`);
  url.searchParams.set('limit', '100');

  if (before) url.searchParams.set('before', before);

  for (;;) {
    const res = await fetch(url, {
      headers: { Authorization: `Bot ${config.token}` }
    });

    if (res.status === 429) {
      const body = await res.json();
      await new Promise(resolve => setTimeout(resolve, Math.ceil(body.retry_after * 1000)));
      continue;
    }

    if (!res.ok) throw new Error(`Discord returned ${res.status} while reading the log channel.`);

    return res.json();
  }
}

async function main() {
  const found = [];
  let before = null;

  for (;;) {
    const page = await fetchPage(before);

    if (page.length === 0) break;

    for (const message of page) {
      const match = message.content && message.content.match(pattern);

      if (match) {
        found.push({
          healer: match[1],
          target: match[2],
          at: Date.parse(message.timestamp)
        });
      }
    }

    before = page[page.length - 1].id;

    if (page.length < 100) break;
  }

  const alreadyRecorded = db.prepare(`
    SELECT 1
    FROM heal_log
    WHERE healer_id = ?
      AND target_id = ?
      AND ABS(created_at - ?) < ?
    LIMIT 1
  `);

  const toAdd = found.filter(item => !alreadyRecorded.get(item.healer, item.target, item.at, WINDOW_MS));

  console.log(`Heal messages found in the log channel: ${found.length}`);
  console.log(`Not yet recorded, so they would be added: ${toAdd.length}`);

  if (!confirmed) {
    console.log('Nothing was added. To add them, run: node src/backfillheals.js --confirm');
    return;
  }

  const insert = db.prepare(`
    INSERT INTO heal_log (healer_id, target_id, created_at)
    VALUES (?, ?, ?)
  `);

  db.transaction(() => {
    for (const item of toAdd) {
      insert.run(item.healer, item.target, item.at);
    }
  })();

  console.log(`Added ${toAdd.length} heals to heal_log.`);
}

main()
  .catch(error => {
    console.error('Backfill failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    db.close();
  });