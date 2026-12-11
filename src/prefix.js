const { ApplicationCommandOptionType, MessageFlags } = require('discord.js');

const config = require('./config');
const { checkAccess } = require('./access');
const { postTemporary, PRIVATE_REPLY_MS } = require('./ui');

const PREFIX = process.env.COMMAND_PREFIX || '!';

// Prefix commands cannot send Discord's private (ephemeral) replies, and the bot does not
// send DMs. Private results are posted in the channel for the user only, with a Dismiss
// button, and are removed automatically.
function createSender(message) {
  return async (payload, isPrivate) => {
    if (!isPrivate) return message.channel.send(payload);

    return postTemporary(message.channel, message.author, payload, PRIVATE_REPLY_MS);
  };
}

function normalize(payload) {
  const data = typeof payload === 'string' ? { content: payload } : { ...payload };
  const isPrivate = Boolean(data.ephemeral) || ((data.flags || 0) & MessageFlags.Ephemeral) !== 0;

  delete data.ephemeral;
  delete data.flags;

  return {
    data: { allowedMentions: { parse: [] }, ...data },
    isPrivate
  };
}

function parseUserToken(token) {
  const match = token.match(/^<@!?(\d{17,20})>$/) || token.match(/^(\d{17,20})$/);

  return match ? match[1] : null;
}

function findChoice(option, token) {
  const lowered = token.toLowerCase();
  const choice = option.choices.find(
    candidate =>
      String(candidate.value).toLowerCase() === lowered ||
      candidate.name.toLowerCase() === lowered
  );

  return choice ? choice.value : null;
}

function usageText(commandPath, optionDefs) {
  const parts = optionDefs.map(option => (option.required ? `<${option.name}>` : `[${option.name}]`));

  return `Usage: ${PREFIX}${commandPath} ${parts.join(' ')}`.trim();
}

async function resolveOptions(message, optionDefs, tokens) {
  const values = new Map();
  const resolved = new Map();
  let position = 0;

  for (const option of optionDefs) {
    const token = tokens[position];

    if (token === undefined) {
      if (option.required) throw new Error(`Missing ${option.name}.`);
      continue;
    }

    position++;

    if (option.type === ApplicationCommandOptionType.User) {
      const id = parseUserToken(token);

      if (!id) throw new Error(`${option.name} must be a @mention or a user ID.`);

      const user = message.mentions.users.get(id)
        || await message.client.users.fetch(id).catch(() => null);

      if (!user) throw new Error(`Could not find the user for ${option.name}.`);

      const member = message.mentions.members?.get(id)
        || await message.guild.members.fetch(id).catch(() => null);

      resolved.set(option.name, { user, member });

    } else if (option.type === ApplicationCommandOptionType.Integer) {
      const number = Number(token);

      if (!Number.isInteger(number)) throw new Error(`${option.name} must be a whole number.`);

      values.set(option.name, number);

    } else if (option.type === ApplicationCommandOptionType.String) {
      if (option.choices && option.choices.length) {
        const value = findChoice(option, token);

        if (value === null) {
          throw new Error(`${option.name} must be one of: ${option.choices.map(choice => choice.name).join(', ')}.`);
        }

        values.set(option.name, value);
      } else {
        values.set(option.name, token);
      }
    }
  }

  return { values, resolved };
}

function createContext(message, send, name, values, resolved, subcommand) {
  let lastSent = null;
  let deferPrivate = false;

  const context = {
    id: message.id,
    commandName: name,
    client: message.client,
    guild: message.guild,
    channel: message.channel,
    user: message.author,
    member: message.member,
    memberPermissions: message.member ? message.member.permissions : null,
    replied: false,
    deferred: false,
    options: {
      getSubcommand: () => subcommand,
      getUser: (optionName, required = false) => {
        const entry = resolved.get(optionName);

        if (!entry && required) throw new Error(`Missing ${optionName}.`);

        return entry ? entry.user : null;
      },
      getMember: (optionName) => {
        const entry = resolved.get(optionName);

        return entry ? entry.member : null;
      },

      getInteger: (optionName, required = false) => {
        if (!values.has(optionName)) {
          if (required) throw new Error(`Missing ${optionName}.`);

          return null;
        }

        return values.get(optionName);
      },

      getString: (optionName, required = false) => {
        if (!values.has(optionName)) {
          if (required) throw new Error(`Missing ${optionName}.`);

          return null;
        }

        return values.get(optionName);
      }
    },
    async deferReply(options = {}) {
      context.deferred = true;
      deferPrivate = Boolean(options.ephemeral) || ((options.flags || 0) & MessageFlags.Ephemeral) !== 0;
    },
    async reply(payload) {
      const { data, isPrivate } = normalize(payload);

      context.replied = true;
      lastSent = await send(data, isPrivate);

      return lastSent;
    },
    async editReply(payload) {
      const { data, isPrivate } = normalize(payload);

      context.replied = true;

      if (lastSent) {
        try {
          return await lastSent.edit(data);
        } catch {
          lastSent = null;
        }
      }

      lastSent = await send(data, isPrivate || deferPrivate);

      return lastSent;
    },
    async followUp(payload) {
      const { data, isPrivate } = normalize(payload);

      context.replied = true;

      return send(data, isPrivate);
    }
  };

  return context;
}

async function handleCommandMessage(client, message) {
  if (message.author.bot || !message.guild) return;
  if (message.guild.id !== config.guildId) return;
  if (!message.content.startsWith(PREFIX)) return;

  const tokens = message.content.slice(PREFIX.length).trim().split(/\s+/).filter(Boolean);
  const name = (tokens.shift() || '').toLowerCase();
  const command = client.commands.get(name);

  if (!command) return;

  const send = createSender(message);

  const denial = checkAccess({
    commandName: name,
    user: message.author,
    memberPermissions: message.member ? message.member.permissions : null
  });

  if (denial) {
    return send({ content: denial, allowedMentions: { parse: [] } }, true);
  }

  const definition = command.data.toJSON();
  const topLevel = definition.options || [];
  const subcommands = topLevel.filter(option => option.type === ApplicationCommandOptionType.Subcommand);

  let optionDefs = topLevel;
  let subcommand = null;
  let commandPath = name;

  if (subcommands.length) {
    const chosen = (tokens.shift() || '').toLowerCase();
    const match = subcommands.find(option => option.name === chosen);

    if (!match) {
      return send({
        content: `Usage: ${PREFIX}${name} <${subcommands.map(option => option.name).join('|')}>`,
        allowedMentions: { parse: [] }
      }, false);
    }

    subcommand = match.name;
    commandPath = `${name} ${match.name}`;
    optionDefs = match.options || [];
  }

  let resolution;

  try {
    resolution = await resolveOptions(message, optionDefs, tokens);
  } catch (error) {
    return send({
      content: `${error.message}\n${usageText(commandPath, optionDefs)}`,
      allowedMentions: { parse: [] }
    }, false);
  }

  const context = createContext(
    message,
    send,
    name,
    resolution.values,
    resolution.resolved,
    subcommand
  );

  try {
    await command.execute(context);
  } catch (error) {
    console.error(`Command ${PREFIX}${name} failed:`, error);

    const payload = {
      content: 'Something went wrong while running that command.',
      ephemeral: true
    };

    if (context.replied || context.deferred) {
      await context.followUp(payload);
    } else {
      await context.reply(payload);
    }
  }
}

module.exports = {
  handleCommandMessage,
  PREFIX
};