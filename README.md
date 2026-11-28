# Santa vs Grinch — The Fourth Wall

A separate Discord.js + SQLite project. Stage 1 provides the bot foundation, database schema, and two test slash commands.

## Requirements
- Node.js 22.12 or newer
- A Discord application and bot token

## Setup (Windows PowerShell)
1. Install Node.js LTS from https://nodejs.org/.
2. Extract this folder somewhere convenient, e.g. `Documents\santa-vs-grinch`.
3. Open PowerShell in this folder.
4. Run `npm install`.
5. Copy `.env.example` to `.env` and fill in `DISCORD_TOKEN`, `CLIENT_ID`, and `GUILD_ID`.
6. In the Discord Developer Portal, enable the **Server Members Intent**. Message Content Intent is not needed for this Stage 1 foundation.
7. Invite the bot with the `bot` and `applications.commands` scopes and the `Manage Roles` permission. Give it only the permissions it needs.
8. Run `npm run deploy:commands` once to register `/ping` and `/event-status` in your server.
9. Run `npm start` to start the bot.
10. Try `/ping` and `/event-status` in Discord.

## Important security notes
- Never share your bot token or `.env` file. If the token is exposed, reset it in the Developer Portal immediately.
- Do not commit `.env`, `node_modules`, or the database file to GitHub.
- Put the bot's role above the future Santa and Grinch roles, but below administrator roles.

## Current stage
This is only the foundation. Message counting, event controls, role reconciliation, Santa selection, gifts, infection timers, logs, and backups will be added in later stages.
