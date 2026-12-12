/**
 * Scheduler runner.
 *
 * A cron trigger (Cloudflare Cron / Vercel Cron / manual) calls
 * `runDueJobs()`. Each due job is atomically claimed (pending → processing) so
 * two nodes can never send the same run twice. Successful one-time jobs become
 * `sent`; repeating jobs advance `sendAt` to the next future occurrence.
 */
const ScheduledJob = require('../models/ScheduledJob');
const { deliverJob } = require('./scheduledSendService');
const selfDestructService = require('./selfDestructService');
const panicWipeService = require('./panicWipeService');
const accountDeletionService = require('./accountDeletionService');

const MAX_ATTEMPTS = 3;
// A job left in `processing` for longer than this is presumed crashed and is
// made eligible again (e.g. the Worker was killed mid-send).
const STALE_LOCK_MS = 10 * 60 * 1000;

function addMonthsUtc(date, months) {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)
  ).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

/**
 * Next occurrence strictly in the future for a repeating job. Missed
 * occurrences (server down for a while) are skipped so we never burst-send.
 */
function computeNextSendAt(from, repeat, now = new Date()) {
  const base = new Date(from);
  let next;
  if (repeat === 'daily') {
    next = new Date(base.getTime() + 24 * 60 * 60 * 1000);
    while (next <= now) next = new Date(next.getTime() + 24 * 60 * 60 * 1000);
  } else if (repeat === 'weekly') {
    next = new Date(base.getTime() + 7 * 24 * 60 * 60 * 1000);
    while (next <= now) next = new Date(next.getTime() + 7 * 24 * 60 * 60 * 1000);
  } else if (repeat === 'monthly') {
    next = addMonthsUtc(base, 1);
    while (next <= now) next = addMonthsUtc(next, 1);
  } else {
    return null;
  }
  return next;
}

/** Release jobs whose worker died while they were `processing`. */
async function recoverStaleJobs(now = new Date()) {
  const cutoff = new Date(now.getTime() - STALE_LOCK_MS);
  try {
    const res = await ScheduledJob.updateMany(
      { status: 'processing', lockedAt: { $lt: cutoff } },
      { $set: { status: 'pending', lockedAt: null } }
    );
    return res.modifiedCount || 0;
  } catch (_) {
    return 0;
  }
}

/**
 * Claim and deliver all jobs that are due now.
 * Returns an array of `{ id, status, error? }` for logging/tests.
 */
async function runDueJobs({ limit = 25, now = new Date() } = {}) {
  // Self-destruct enforcer: erase expired messages + media on every tick.
  try {
    await selfDestructService.purgeExpired({ now });
  } catch (err) {
    console.error('[Scheduler] self-destruct sweep failed:', err.message);
  }

  // Panic-wipe scheduler: wipe accounts whose duress deadline has passed.
  try {
    await panicWipeService.runDueWipes({ now });
  } catch (err) {
    console.error('[Scheduler] panic wipe sweep failed:', err.message);
  }
  try {
    await accountDeletionService.deleteDueAccounts({ now });
  } catch (err) {
    console.error('[Scheduler] account deletion sweep failed:', err.message);
  }

  await recoverStaleJobs(now);

  const due = await ScheduledJob.find({
    status: 'pending',
    sendAt: { $lte: now },
  })
    .sort({ sendAt: 1 })
    .limit(Math.min(Math.max(limit, 1), 100))
    .select('_id');

  const results = [];

  for (const { _id } of due) {
    // Atomic claim — only the node that flips pending→processing sends it.
    const job = await ScheduledJob.findOneAndUpdate(
      { _id, status: 'pending', sendAt: { $lte: now } },
      { $set: { status: 'processing', lockedAt: new Date() } },
      { new: true }
    );
    if (!job) continue;

    const runCount = job.runCount || 0;
    try {
      await deliverJob(job, { runNonce: runCount });
      const ranAt = new Date();

      if (job.repeat && job.repeat !== 'none') {
        const next = computeNextSendAt(job.sendAt, job.repeat, ranAt);
        await ScheduledJob.updateOne(
          { _id: job._id },
          {
            $set: {
              status: 'pending',
              sendAt: next || job.sendAt,
              lastRunAt: ranAt,
              lastError: '',
              lockedAt: null,
              attempts: 0,
            },
            $inc: { runCount: 1 },
          }
        );
      } else {
        await ScheduledJob.updateOne(
          { _id: job._id },
          {
            $set: {
              status: 'sent',
              lastRunAt: ranAt,
              lastError: '',
              lockedAt: null,
              attempts: 0,
            },
            $inc: { runCount: 1 },
          }
        );
      }
      results.push({ id: String(job._id), status: 'sent' });
    } catch (err) {
      const attempts = (job.attempts || 0) + 1;
      const failed = attempts >= MAX_ATTEMPTS;
      await ScheduledJob.updateOne(
        { _id: job._id },
        {
          $set: {
            status: failed ? 'failed' : 'pending',
            attempts,
            lastError: String((err && err.message) || err).slice(0, 300),
            lockedAt: null,
          },
        }
      );
      results.push({
        id: String(job._id),
        status: failed ? 'failed' : 'retry',
        error: (err && err.message) || String(err),
      });
    }
  }

  return results;
}

module.exports = {
  runDueJobs,
  computeNextSendAt,
  recoverStaleJobs,
  MAX_ATTEMPTS,
};