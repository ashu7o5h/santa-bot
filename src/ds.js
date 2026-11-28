
const { REST, Routes } = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

const commands = [];
const commandsPath = path.join(__dirname, 'commands');

for (const file of fs.readdirSync(commandsPath).filter(f => f.endsWith('.js'))) {
  const filePath = path.join(commandsPath, file);

  try {
    const command = require(filePath);

    if (!command.data || typeof command.data.toJSON !== 'function') {
      console.error(`❌ Invalid command file: ${file}`);
      continue;
    }

    commands.push(command.data.toJSON());
    console.log(`✅ Loaded: ${file}`);

  } catch (error) {
    console.error(`❌ Failed to load ${file}:`, error);
    process.exit(1);
  }
}

const rest = new REST({ version: '10' }).setToken(config.token);

(async () => {
  try {
    console.log(`Registering ${commands.length} guild slash commands...`);

    await rest.put(
      Routes.applicationGuildCommands(config.clientId, config.guildId),
      { body: commands }
    );

    console.log('Slash commands registered successfully.');
  } catch (error) {
    console.error('Failed to register slash commands:', error);
    process.exitCode = 1;
  }
})();
