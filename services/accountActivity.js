/**
 * Records that an account is still in use, for "Delete my account if away for".
 * Writes at most once an hour per account and never throws.
 */
const { User } = require('../models');

const HOUR_MS = 60 * 60 * 1000;

function touch(userId) {
  if (!userId || typeof User.updateOne !== 'function') return;
  try {
    const now = new Date();
    Promise.resolve(
      User.updateOne(
        {
          _id: userId,
          $or: [
            { lastAppActiveAt: null },
            { lastAppActiveAt: { $lt: new Date(now.getTime() - HOUR_MS) } },
          ],
        },
        { $set: { lastAppActiveAt: now } }
      )
    ).catch(() => {});
  } catch (_) {}
}

module.exports = { touch };
