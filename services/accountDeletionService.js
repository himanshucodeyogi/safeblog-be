/**
 * "Delete my account if away for N months".
 *
 * Only accounts whose owner picked a period (`deleteAfterMonths > 0`) are ever
 * considered. Runs from the same minute-cron as scheduled jobs.
 */
const {
  User,
  DecoyBlog,
  BlogComment,
  BlogNotification,
  CallLog,
  CallSignal,
  StatusView,
  StatusInteraction,
} = require('../models');
const panicWipeService = require('./panicWipeService');

const MONTH_CHOICES = [1, 3, 6, 12, 18, 24];

function cutoffFor(months, now) {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  return cutoff;
}

/** Permanently remove one account and everything it owns. */
async function deleteAccount(userId) {
  await panicWipeService.wipeAccount(userId, { keepAccount: false });

  const bots = await User.find({ isBot: true, botOwner: userId })
    .select('_id')
    .lean();
  const ids = [userId, ...bots.map((b) => b._id)];

  await Promise.all([
    DecoyBlog.deleteMany({ userId: { $in: ids } }),
    BlogComment.deleteMany({ userId: { $in: ids } }),
    BlogNotification.deleteMany({
      $or: [{ userId: { $in: ids } }, { actorId: { $in: ids } }],
    }),
    CallLog.deleteMany({
      $or: [{ callerId: { $in: ids } }, { calleeId: { $in: ids } }],
    }),
    CallSignal.deleteMany({
      $or: [{ fromUserId: { $in: ids } }, { toUserId: { $in: ids } }],
    }),
    StatusView.deleteMany({ viewer: { $in: ids } }),
    StatusInteraction.deleteMany({ user: { $in: ids } }),
    User.updateMany(
      { $or: [{ followers: { $in: ids } }, { following: { $in: ids } }] },
      { $pull: { followers: { $in: ids }, following: { $in: ids } } }
    ),
  ]);
  await User.deleteMany({ _id: { $in: ids } });
}

/** Delete every account past its chosen period. Returns how many went. */
async function deleteDueAccounts({ now = new Date(), limit = 10 } = {}) {
  const due = await User.find({
    isBot: { $ne: true },
    $or: MONTH_CHOICES.map((months) => ({
      deleteAfterMonths: months,
      lastAppActiveAt: { $ne: null, $lt: cutoffFor(months, now) },
    })),
  })
    .limit(limit)
    .select('_id')
    .lean();

  let removed = 0;
  for (const row of due) {
    try {
      await deleteAccount(row._id);
      removed += 1;
    } catch (err) {
      console.error('[AccountDeletion] failed for', String(row._id), err.message);
    }
  }
  return removed;
}

module.exports = { MONTH_CHOICES, deleteAccount, deleteDueAccounts };
