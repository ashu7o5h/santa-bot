const config = require('./config');
const db = require('./database');

const confirmed = process.argv.includes('--confirm');
const channelId = config.eventLogChannelId;
const pattern = /🦠 <@!?(\d+)> infected <@!?(\d+)>/;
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
          infector: match[1],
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
    FROM infection_log
    WHERE infector_id = ?
      AND target_id = ?
      AND ABS(created_at - ?) < ?
    LIMIT 1
  `);

  const toAdd = found.filter(item => !alreadyRecorded.get(item.infector, item.target, item.at, WINDOW_MS));

  console.log(`Infection messages found in the log channel: ${found.length}`);
  console.log(`Not yet recorded, so they would be added: ${toAdd.length}`);

  if (!confirmed) {
    console.log('Nothing was added. To add them, run: node src/backfillinfections.js --confirm');
    return;
  }

  const insert = db.prepare(`
    INSERT INTO infection_log (infector_id, target_id, created_at)
    VALUES (?, ?, ?)
  `);

  db.transaction(() => {
    for (const item of toAdd) {
      insert.run(item.infector, item.target, item.at);
    }
  })();

  console.log(`Added ${toAdd.length} infections to infection_log.`);
}

main()
  .catch(error => {
    console.error('Backfill failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    db.close();
  });