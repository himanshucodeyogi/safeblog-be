/**
 * Panic wipe.
 *
 * Erases all chat data, statuses, schedules and templates tied to an account,
 * on demand (Privacy & Security → Panic Wipe) or automatically after a duress
 * (wrong-PIN) unlock that the owner never cancels. The account itself survives
 * so the owner keeps their login; Thor Bot is re-provisioned afterwards.
 */
const {
  User,
  PrivateChat,
  Message,
  Status,
  ScheduledJob,
  MessageTemplate,
} = require('../models');
const deviceSessionService = require('./deviceSessionService');
const botService = require('./botService');

/**
 * Erase one account's private data. Never throws — returns a summary with all
 * counts zeroed when nothing matched.
 */
async function wipeAccount(userId, { notice, keepAccount = true } = {}) {
  const empty = {
    chats: 0,
    messages: 0,
    statuses: 0,
    jobs: 0,
    templates: 0,
    devices: 0,
  };
  if (!userId) return empty;

  const chats = await PrivateChat.find({ participants: userId })
    .select('_id')
    .lean();
  const chatIds = chats.map((c) => c._id);

  const [messages, statuses, jobs, templates, devices] = await Promise.all([
    chatIds.length
      ? Message.deleteMany({ chatId: { $in: chatIds } })
      : { deletedCount: 0 },
    Status.deleteMany({ user: userId }),
    ScheduledJob.deleteMany({ userId }),
    MessageTemplate.deleteMany({ userId }),
    deviceSessionService.revokeOthers(userId, null),
  ]);

  if (chatIds.length) {
    await PrivateChat.deleteMany({ _id: { $in: chatIds } });
  }

  await User.updateOne({ _id: userId }, { $set: { pendingWipeAt: null } });

  // Give the owner a clean assistant chat back (not when the account is going).
  if (keepAccount) await botService.getOrCreateBotForUser(userId).catch(() => {});
  if (keepAccount && notice) {
    botService
      .sendBotNotice(userId, notice, { preview: '🔥 Panic wipe complete' })
      .catch(() => {});
  }

  return {
    chats: chatIds.length,
    messages: messages.deletedCount || 0,
    statuses: statuses.deletedCount || 0,
    jobs: jobs.deletedCount || 0,
    templates: templates.deletedCount || 0,
    devices: devices || 0,
  };
}

/**
 * Run every wipe whose deadline has passed. Called from the same minute-cron as
 * scheduled jobs. Returns the number of accounts wiped.
 */
async function runDueWipes({ now = new Date(), limit = 25 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 200);
  const due = await User.find({ pendingWipeAt: { $ne: null, $lte: now } })
    .sort({ pendingWipeAt: 1 })
    .limit(safeLimit)
    .select('_id')
    .lean();

  let wiped = 0;
  for (const row of due) {
    try {
      // Atomic claim: only the node that clears pendingWipeAt performs the wipe.
      const claimed = await User.findOneAndUpdate(
        { _id: row._id, pendingWipeAt: { $ne: null, $lte: now } },
        { $set: { pendingWipeAt: null } },
        { new: true }
      ).select('_id');
      if (!claimed) continue;
      await wipeAccount(row._id, {
        notice:
          '🔥 Scheduled panic wipe ran. A wrong PIN was entered and never ' +
          'corrected in time, so all conversations, messages, statuses and ' +
          'scheduled items tied to this account were erased.',
      });
      wiped += 1;
    } catch (err) {
      console.error('[PanicWipe] failed for user', String(row._id), err.message);
    }
  }
  return wiped;
}

module.exports = { wipeAccount, runDueWipes };
