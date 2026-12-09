const fs = require('node:fs');
const path = require('node:path');
const {
  Client,
  Collection,
  GatewayIntentBits,
  Events,
  MessageFlags,
  Partials
} = require('discord.js');

const config = require('./config');
const db = require('./database');
const { setLogClient, logEvent } = require('./logger');
const { handleRoleChange } = require('./roles');
const { checkAccess } = require('./access');
const { handleCommandMessage, PREFIX } = require('./prefix');
const { startSantaScheduler } = require('./santascheduler');
const { startGrinchScheduler } = require('./grinch');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages
  ],
  partials: [
    Partials.Channel
  ]
});

client.commands = new Collection();

const commandsPath = path.join(__dirname, 'commands');

for (const file of fs.readdirSync(commandsPath).filter(f => f.endsWith('.js'))) {
  const command = require(path.join(commandsPath, file));
  client.commands.set(command.data.name, command);
}

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);
  console.log(`Santa vs Grinch foundation is online. Command prefix: ${PREFIX}`);

  setLogClient(readyClient);
  logEvent('🤖 The Santa vs Grinch bot is online.');

  startSantaScheduler(client);
  startGrinchScheduler(client);
});

client.on(Events.GuildMemberUpdate, handleRoleChange);

client.on(Events.MessageCreate, (message) => {
  if (!message.guild) return;
  if (message.guild.id !== config.guildId) return;
  if (message.author.bot || message.webhookId) return;

  const state = db.prepare(`
    SELECT is_complete, baseline_started_at
    FROM count_state
    WHERE id = 1
  `).get();

  if (!state) return;
  if (message.createdTimestamp < state.baseline_started_at) return;
   
  db.prepare(`
    INSERT INTO daily_activity (user_id, day, msg_count)
    VALUES (?, ?, 1)
    ON CONFLICT(user_id, day) DO UPDATE SET
      msg_count = msg_count + 1
  `).run(message.author.id, new Date(message.createdTimestamp).toISOString().slice(0, 10));

  if (state.is_complete) {
    db.prepare(`
      INSERT INTO users (user_id, msg_count, live_msg_count)
      VALUES (?, 1, 1)
      ON CONFLICT(user_id) DO UPDATE SET
        msg_count = MIN(500, msg_count + 1),
        live_msg_count = MIN(500, live_msg_count + 1)
    `).run(message.author.id);

    const user = db.prepare(`
      SELECT msg_count, opted_out
      FROM users
      WHERE user_id = ?
    `).get(message.author.id);

    if (user.msg_count >= 500 && !user.opted_out) {
      db.prepare(`
        INSERT OR IGNORE INTO participants (
          guild_id, user_id, registered_at
        )
        VALUES (?, ?, ?)
      `).run(config.guildId, message.author.id, Date.now());
    }
  } else {
    db.prepare(`
      INSERT INTO users (user_id, live_msg_count)
      VALUES (?, 1)
      ON CONFLICT(user_id) DO UPDATE SET
        live_msg_count = MIN(500, live_msg_count + 1)
    `).run(message.author.id);
  }
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || message.webhookId) return;

  if (!message.guild) {
    const match = message.content.trim().match(/^\.page\s+(\d+)$/i);

    if (!match) return;

    const page = Number(match[1]);

    if (!Number.isSafeInteger(page) || page < 1) {
      return message.reply('Please provide a valid page number.');
    }

    const statusCommand = client.commands.get('status');

    if (!statusCommand) return;

    const state = db.prepare(`
      SELECT paused, paused_at, started_at, ends_at
      FROM event_state
      WHERE id = 1
    `).get();

    if (!state || !state.started_at) {
      return message.reply('The event has not started yet.');
    }

    if (state.ends_at) {
      return message.reply('The event has ended.');
    }

    const content = statusCommand.buildPage(page, state);

    if (!content) {
      return message.reply('That page does not exist. Please try another page number.');
    }

    return message.reply({
      content,
      allowedMentions: { parse: [] }
    });
  }

  if (message.guild.id !== config.guildId) return;

  handleCommandMessage(client, message).catch(error => {
    console.error('Command handling failed:', error);
  });
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const command = client.commands.get(interaction.commandName);
  if (!command) return;

  try {
    const denial = checkAccess(interaction);

    if (denial) {
      return interaction.reply({
        content: denial,
        flags: MessageFlags.Ephemeral
      });
    }

    await command.execute(interaction);
  } catch (error) {
    console.error(`Command /${interaction.commandName} failed:`, error);

    const payload = {
      content: 'Something went wrong while running that command.',
      flags: MessageFlags.Ephemeral
    };

    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(payload);
    } else {
      await interaction.reply(payload);
    }
  }
});

client.login(config.token);