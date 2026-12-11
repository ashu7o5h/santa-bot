const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  Routes
} = require('discord.js');

const db = require('../database');
const config = require('../config');
const { logEvent } = require('../logger');

const MINIMUM = 500;
const CONCURRENCY = 5;

const EXCLUDED_CHANNELS = new Set([
  ...(config.countExcludedChannels || []),
]);
const EXCLUDED_CATEGORIES = new Set([
  ...(config.countExcludedCategories || []),
]);

const INCLUDED_CHANNELS = new Set([
  ...(config.countIncludedChannels || ['1552706025868501004']),
]);
const INCLUDED_CATEGORIES = new Set([
  ...(config.countIncludedCategories || []),
]);
const ONLY_SELECTED = INCLUDED_CHANNELS.size > 0 || INCLUDED_CATEGORIES.size > 0;

const isExcluded = (channel) => {
  if (
    EXCLUDED_CHANNELS.has(channel.id) ||
    (channel.parentId && EXCLUDED_CATEGORIES.has(channel.parentId))
  ) return true;

  if (ONLY_SELECTED) {
    const selected =
      INCLUDED_CHANNELS.has(channel.id) ||
      (channel.parentId && INCLUDED_CATEGORIES.has(channel.parentId));
    return !selected;
  }

  return false;
};

const DISCORD_EPOCH = 1420070400000n;
const toSnowflake = (ms) => ((BigInt(ms) - DISCORD_EPOCH) << 22n).toString();

let resetDoneThisBoot = false;
let scanRunning = false;

const buildMemberList = async (guild) => {
  const members = await guild.members.fetch();

  const rows = db.prepare(`
    SELECT p.user_id
    FROM participants p
    JOIN users u ON u.user_id = p.user_id
    WHERE p.guild_id = ? AND u.opted_out = 0
    ORDER BY u.msg_count DESC, p.user_id
  `).all(guild.id);

  const lines = [];

  for (const row of rows) {
    const member = members.get(row.user_id);
    if (!member || member.user.bot) continue;

    lines.push(`**${lines.length + 1}.** ${member.displayName} (<@${row.user_id}>)`);
  }

  const chunks = [];
  let current = `🎅 **Eligible members (${lines.length})**\n\n`;

  for (const line of lines) {
    if (current.length + line.length + 1 > 1900) {
      chunks.push(current);
      current = '';
    }

    current += line + '\n';
  }

  chunks.push(current);
  return chunks;
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('count')
    .setDescription('Check message counts and event participants.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({
        content: 'You need Administrator permission to use this command.',
        ephemeral: true
      });
    }

    if (!interaction.guild || interaction.guild.id !== config.guildId) {
      return interaction.reply({
        content: 'This command can only be used in the configured event server.',
        ephemeral: true
      });
    }

    await interaction.deferReply({ ephemeral: true });

    const guild = interaction.guild;
    const guildId = guild.id;
    const now = Date.now();

    try {
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
    } catch (e) {
      console.warn('Could not set SQLite pragmas:', e.message);
    }

    let tokenExpired = false;

    const updateReply = async (content, final = false) => {
      if (!tokenExpired) {
        try {
          await interaction.editReply(content);
          return;
        } catch (error) {
          tokenExpired = true;
          console.error('Could not update count status:', error.message);
        }
      }

      if (final) {
        console.log(`[count] ${content.replace(/\*\*/g, '')}`);
        try {
          await require('../ui').postTemporary(interaction.channel, interaction.user, content, 60 * 1000);
        } catch (error) {
          console.error('Could not post count result:', error.message);
        }
      }
    };

    const sendMemberList = async () => {
      let chunks;

      try {
        chunks = await buildMemberList(guild);
      } catch (error) {
        console.error('Could not build member list:', error.message);
        return;
      }

      for (const chunk of chunks) {
        if (!tokenExpired) {
          try {
            await interaction.followUp({
              content: chunk,
              ephemeral: true,
              allowedMentions: { parse: [] }
            });
            continue;
          } catch (error) {
            tokenExpired = true;
          }
        }

        try {
          await require('../ui').postTemporary(interaction.channel, interaction.user, chunk, 60 * 1000);
        } catch (error) {
          console.error('Could not post member list:', error.message);
          break;
        }
      }
    };

    let progressTimer = null;
    let flushTimer = null;

    if (scanRunning) {
      return updateReply('⏳ A count is already running. Wait for it to finish, then run /count again.');
    }
    scanRunning = true;

    logEvent(`🔎 ${interaction.user} started a message count.`);

    try {
      if (!resetDoneThisBoot) {
        db.transaction(() => {
          db.prepare(`
            INSERT INTO count_state (id, guild_id, baseline_started_at, is_complete)
            VALUES (1, ?, ?, 0)
            ON CONFLICT(id) DO UPDATE SET
              guild_id = excluded.guild_id,
              baseline_started_at = excluded.baseline_started_at,
              completed_at = NULL,
              is_complete = 0
          `).run(guildId, now);
          db.prepare(`UPDATE users SET msg_count = 0, live_msg_count = 0`).run();
          db.prepare(`DELETE FROM historical_counts`).run();
          db.prepare(`DELETE FROM count_scan_channels WHERE guild_id = ?`).run(guildId);
        })();
        resetDoneThisBoot = true;
      }

      let scanState = db.prepare(`SELECT * FROM count_state WHERE id = 1`).get();

      if (scanState?.is_complete) {
        const stats = db.prepare(`
          SELECT COUNT(*) AS members,
                 SUM(CASE WHEN msg_count >= ? THEN 1 ELSE 0 END) AS eligible
          FROM users
        `).get(MINIMUM);

        const participantCount = db.prepare(
          `SELECT COUNT(*) AS count FROM participants WHERE guild_id = ?`
        ).get(guildId).count;

        const optedOutCount = db.prepare(
          `SELECT COUNT(*) AS count FROM users WHERE opted_out = 1`
        ).get().count;

        await updateReply(
          `✅ **Saved message counts**\n\n` +
          `Members counted: **${stats.members || 0}**\n` +
          `Members reaching 500: **${stats.eligible || 0}**\n` +
          `Eligible participants: **${participantCount}**\n` +
          `Permanently opted out: **${optedOutCount}**\n\n` +
          `No history scan was needed. Live tracking is active!`
        );

        logEvent(
          `📊 Saved counts were reused. Eligible participants: ${participantCount}. Permanently opted out: ${optedOutCount}.`
        );

        return sendMemberList();
      }

      if (!scanState) {
        db.transaction(() => {
          db.prepare(`
            INSERT INTO count_state (id, guild_id, baseline_started_at, is_complete)
            VALUES (1, ?, ?, 0)
          `).run(guildId, now);
          db.prepare(`UPDATE users SET msg_count = 0, live_msg_count = 0`).run();
          db.prepare(`DELETE FROM historical_counts`).run();
          db.prepare(`DELETE FROM count_scan_channels`).run();
        })();

        scanState = db.prepare(`SELECT * FROM count_state WHERE id = 1`).get();
      }

      if (scanState.guild_id !== guildId) {
        logEvent('⚠️ A count was blocked because the saved scan belongs to a different server.');
        return updateReply('❌ The saved scan belongs to a different server.');
      }

      const baseline = scanState.baseline_started_at;
      const baselineSnowflake = toSnowflake(baseline);

      const [channels, members] = await Promise.all([
        guild.channels.fetch(),
        guild.members.fetch()
      ]);

      const me = guild.members.me;

      const textChannels = [...channels.values()].filter(channel =>
        channel &&
        !isExcluded(channel) &&
        channel.isTextBased() &&
        channel.messages &&
        typeof channel.messages.fetch === 'function' &&
        channel.permissionsFor(me)?.has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.ReadMessageHistory
        ])
      );

      const saveChannel = db.prepare(`
        INSERT OR IGNORE INTO count_scan_channels (
          guild_id, channel_id, last_message_id, completed
        ) VALUES (?, ?, NULL, 0)
      `);
      db.transaction(() => {
        for (const channel of textChannels) saveChannel.run(guildId, channel.id);
      })();

      const allowed = new Set(textChannels.map(c => c.id));
      const markDone = db.prepare(`
        UPDATE count_scan_channels SET completed = 1
        WHERE guild_id = ? AND channel_id = ?
      `);
      db.transaction(() => {
        const open = db.prepare(`
          SELECT channel_id FROM count_scan_channels
          WHERE guild_id = ? AND completed = 0
        `).all(guildId);
        for (const row of open) {
          if (!allowed.has(row.channel_id)) markDone.run(guildId, row.channel_id);
        }
      })();

      const channelStates = db.prepare(`
        SELECT * FROM count_scan_channels
        WHERE guild_id = ? AND completed = 0
      `).all(guildId).filter(s => allowed.has(s.channel_id));

      const hist = new Map(
        db.prepare(`SELECT user_id, msg_count FROM historical_counts`).all()
          .map(r => [r.user_id, r.msg_count])
      );
      const live = new Map(
        db.prepare(`SELECT user_id, live_msg_count FROM users WHERE live_msg_count > 0`).all()
          .map(r => [r.user_id, r.live_msg_count])
      );

      const needy = new Set();
      for (const member of members.values()) {
        if (member.user.bot) continue;
        const total = (hist.get(member.id) || 0) + (live.get(member.id) || 0);
        if (total < MINIMUM) needy.add(member.id);
      }

      const addCount = db.prepare(`
        INSERT INTO historical_counts (user_id, msg_count)
        VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          msg_count = MIN(${MINIMUM}, msg_count + excluded.msg_count)
      `);
      const saveProgress = db.prepare(`
        UPDATE count_scan_channels
        SET last_message_id = ?, completed = ?
        WHERE guild_id = ? AND channel_id = ?
      `);

      let pendingDeltas = new Map();
      let pendingProgress = new Map();
      const writePending = db.transaction((deltas, progress) => {
        for (const [userId, delta] of deltas) addCount.run(userId, delta);
        for (const [channelId, p] of progress) {
          saveProgress.run(p.oldestId, p.finished ? 1 : 0, guildId, channelId);
        }
      });
      const flushPending = () => {
        if (!pendingDeltas.size && !pendingProgress.size) return;
        const d = pendingDeltas;
        const p = pendingProgress;
        pendingDeltas = new Map();
        pendingProgress = new Map();
        writePending(d, p);
      };

      let requests = 0;
      const startedAt = Date.now();
      const onRateLimit = (info) =>
        console.warn(`[count] rate limited: ${info.route} (waiting ${info.timeToReset}ms)`);
      guild.client.rest.on('rateLimited', onRateLimit);

      let messagesScanned = 0;
      let completedChannels = 0;
      let skippedChannels = 0;
      let stopEarly = false;
      let currentChannels = new Set();

      await updateReply(
        `🔎 **Initial historical scan started/resumed!**\n\n` +
        `Channels remaining: **${channelStates.length}**\n` +
        `Members still below 500: **${needy.size}**\n` +
        `Live message tracking is collecting new messages separately.`
      );

      flushTimer = setInterval(flushPending, 2000);

      progressTimer = setInterval(() => {
        const secs = Math.max(1, (Date.now() - startedAt) / 1000);
        console.log(
          `[count] ${requests} requests, ${(requests / secs).toFixed(1)} req/s, ` +
          `${Math.round(messagesScanned / secs)} msgs/s`
        );
        updateReply(
          `🔎 **Scanning historical messages...**\n\n` +
          `Channels completed: **${completedChannels}** / ${channelStates.length}\n` +
          `Scanning now: ${[...currentChannels].slice(0, 6).map(n => `#${n}`).join(', ') || '—'}\n` +
          `Messages inspected this run: **${messagesScanned.toLocaleString()}**\n` +
          `Members still below 500: **${needy.size}**\n\n` +
          `Your live messages are being saved separately.`
        );
      }, 5000);

      const scanChannel = async (state) => {
        const channel = channels.get(state.channel_id);
        if (!channel) {
          skippedChannels++;
          return;
        }

        currentChannels.add(channel.name);

        try {
          let before = state.last_message_id || baselineSnowflake;
          let finished = false;

          while (!finished && !stopEarly) {
            const batch = await channel.client.rest.get(
              Routes.channelMessages(channel.id),
              { query: new URLSearchParams({ limit: '100', before }) }
            );

            const deltas = new Map();
            for (const message of batch) {
              if (message.author.bot) continue;
              deltas.set(message.author.id, (deltas.get(message.author.id) || 0) + 1);
            }

            finished = batch.length < 100;
            const oldestId = batch.length ? batch[batch.length - 1].id : before;

            requests++;
            for (const [userId, delta] of deltas) {
              pendingDeltas.set(userId, (pendingDeltas.get(userId) || 0) + delta);
            }
            pendingProgress.set(channel.id, { oldestId, finished });
            before = oldestId;
            messagesScanned += batch.length;

            for (const [userId, delta] of deltas) {
              const total = (hist.get(userId) || 0) + delta;
              hist.set(userId, Math.min(MINIMUM, total));
              if (needy.has(userId) && hist.get(userId) + (live.get(userId) || 0) >= MINIMUM) {
                needy.delete(userId);
              }
            }

            if (needy.size === 0) stopEarly = true;
          }

          if (finished) completedChannels++;
        } catch (error) {
          skippedChannels++;
          console.error(`Could not scan #${channel.name}:`, error.message);
        } finally {
          currentChannels.delete(channel.name);
        }
      };

      let nextIndex = 0;
      const worker = async () => {
        while (!stopEarly) {
          const i = nextIndex++;
          if (i >= channelStates.length) return;
          await scanChannel(channelStates[i]);
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, channelStates.length) }, worker)
      );

      clearInterval(progressTimer);
      clearInterval(flushTimer);
      progressTimer = null;
      guild.client.rest.off('rateLimited', onRateLimit);
      flushPending();

      if (stopEarly) {
        db.prepare(`
          UPDATE count_scan_channels SET completed = 1 WHERE guild_id = ?
        `).run(guildId);
      }

      if (skippedChannels > 0 && !stopEarly) {
        logEvent(
          `⚠️ The message count paused because ${skippedChannels} channel(s) failed. ` +
          `Progress was saved. Run /count again after fixing channel permissions.`
        );

        return updateReply(
          `⚠️ **Scan paused because some channels failed.**\n\n` +
          `Channels completed this run: **${completedChannels}**\n` +
          `Channels skipped: **${skippedChannels}**\n\n` +
          `Your progress has been saved. Fix channel permissions and run /count again to resume.`,
          true
        );
      }

      const unfinished = db.prepare(`
        SELECT COUNT(*) AS count FROM count_scan_channels
        WHERE guild_id = ? AND completed = 0
      `).get(guildId).count;

      if (unfinished > 0) {
        logEvent(`⚠️ The message count has ${unfinished} unfinished channel(s). Run /count again to continue.`);

        return updateReply(`⚠️ Some channels remain unfinished. Run /count again to continue.`, true);
      }

      const finishScan = db.transaction(() => {
        db.prepare(`
          UPDATE users
          SET msg_count = MIN(${MINIMUM}, COALESCE((
            SELECT h.msg_count FROM historical_counts h
            WHERE h.user_id = users.user_id
          ), 0) + live_msg_count)
        `).run();

        db.prepare(`
          INSERT INTO users (user_id, msg_count, live_msg_count)
          SELECT user_id, msg_count, 0 FROM historical_counts
          WHERE true
          ON CONFLICT(user_id) DO NOTHING
        `).run();

        db.prepare(`DELETE FROM participants WHERE guild_id = ?`).run(guildId);

                const addParticipant = db.prepare(`
          INSERT OR IGNORE INTO participants (guild_id, user_id, registered_at)
          SELECT ?, user_id, ?
          FROM users
          WHERE user_id = ? AND (msg_count >= ${MINIMUM} OR manual_participant = 1) AND opted_out = 0
        `);

        const ts = Date.now();
        for (const member of members.values()) {
          if (member.user.bot) continue;
          addParticipant.run(guildId, ts, member.id);
        }

        const participantCount = db.prepare(
          `SELECT COUNT(*) AS count FROM participants WHERE guild_id = ?`
        ).get(guildId).count;

        db.prepare(`
          UPDATE count_state SET is_complete = 1, completed_at = ? WHERE id = 1
        `).run(Date.now());

        db.prepare(`
          INSERT INTO eligibility_scan (
            id, guild_id, scanned_at, total_messages, eligible_count, skipped_channels
          ) VALUES (1, ?, ?, ?, ?, 0)
          ON CONFLICT(id) DO UPDATE SET
            guild_id = excluded.guild_id,
            scanned_at = excluded.scanned_at,
            total_messages = excluded.total_messages,
            eligible_count = excluded.eligible_count,
            skipped_channels = 0
        `).run(guildId, Date.now(), messagesScanned, participantCount);

        return participantCount;
      });

      const participantCount = finishScan();

      const optedOutCount = db.prepare(
        `SELECT COUNT(*) AS count FROM users WHERE opted_out = 1`
      ).get().count;

      logEvent(
        `📊 The message count finished. Eligible participants: ${participantCount}. ` +
        `Permanently opted out: ${optedOutCount}. Messages inspected this run: ${messagesScanned.toLocaleString()}.`
      );

      await updateReply(
        `🎉 **Initial count completed successfully!**\n\n` +
        `Channels completed: **${completedChannels}**${stopEarly ? ' (stopped early: everyone reached 500)' : ''}\n` +
        `Messages inspected this run: **${messagesScanned.toLocaleString()}**\n` +
        `Eligible participants: **${participantCount}**\n` +
        `Permanently opted out: **${optedOutCount}**\n\n` +
        `Live tracking is now active. Future /count commands will be instant!`,
        true
      );

      await sendMemberList();

    } catch (error) {
      console.error('Count failed:', error);
      logEvent('❌ The message count failed. Check the terminal for details.');

      if (progressTimer) clearInterval(progressTimer);
      if (flushTimer) clearInterval(flushTimer);

      await updateReply(
        '❌ The count process failed. Your saved scan progress has been preserved where possible. Check the terminal and run /count again after fixing the error.',
        true
      );
    } finally {
      scanRunning = false;
    }
  },
};