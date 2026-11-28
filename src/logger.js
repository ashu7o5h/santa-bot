const config = require('./config');

let discordClient = null;

function setLogClient(client) {
  discordClient = client;
}

async function logEvent(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);

  if (!discordClient || !config.eventLogChannelId) return;

  try {
    const channel = discordClient.channels.cache.get(config.eventLogChannelId)
      || await discordClient.channels.fetch(config.eventLogChannelId);

    if (!channel || !channel.isTextBased()) return;

    await channel.send({
      content: `📜 <t:${Math.floor(Date.now() / 1000)}:T> ${message}`.slice(0, 1990),
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    console.error('Could not send to the event log channel:', error.message);
  }
}

module.exports = {
  setLogClient,
  logEvent
};