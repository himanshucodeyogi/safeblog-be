/**
 * Scheduled messages / actions API.
 *
 *   POST   /api/chat/jobs              create a scheduled action
 *   GET    /api/chat/jobs              list the caller's scheduled actions
 *   GET    /api/chat/jobs/:id          one action
 *   PATCH  /api/chat/jobs/:id          edit a pending action
 *   DELETE /api/chat/jobs/:id          cancel an action
 *   POST   /api/chat/jobs/:id/run-now  deliver a pending action immediately
 *
 * The cron entry point lives at POST /api/jobs/run-due (see api/index.js) and
 * is protected by CRON_SECRET, not by a user token.
 */
const mongoose = require('mongoose');
const { PrivateChat, ScheduledJob } = require('../models');
const botService = require('../services/botService');
const mediaService = require('../services/mediaService');
const schedulerService = require('../services/schedulerService');
const { deliverJob } = require('../services/scheduledSendService');

const MESSAGE_TYPES = ['text', 'image', 'voice', 'video', 'file', 'gif'];
// Media that is a real uploaded file and therefore needs a Cloudinary/URL.
// Voice notes are duration-based placeholders in this app, so they are exempt.
const MEDIA_URL_REQUIRED = new Set(['image', 'video', 'file', 'gif']);
const REPEATS = ['none', 'daily', 'weekly', 'monthly'];
// Targets that deliver a chat message (require a chat/bot recipient).
const MESSAGE_TARGETS = new Set(['contact', 'bot']);
// Every target the jobs API accepts.
const ALL_TARGETS = new Set(['contact', 'bot', 'group', 'blog', 'status']);
const STATUS_TYPES = ['text', 'image', 'video', 'link'];
const MOODS = [
  'Happy', 'Reflective', 'Anxious', 'Sad', 'Calm', 'Grateful', 'Funny',
  'Motivated',
];

function serializeJob(job) {
  return {
    id: job._id,
    targetType: job.targetType,
    targetId: job.targetId,
    payload: job.payload,
    sendAsUser: !!job.sendAsUser,
    sendAt: job.sendAt,
    repeat: job.repeat,
    tzOffsetMinutes: job.tzOffsetMinutes || 0,
    status: job.status,
    runCount: job.runCount || 0,
    attempts: job.attempts || 0,
    lastError: job.lastError || '',
    lastRunAt: job.lastRunAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

/** Validate a chat-message payload. Returns an error string or null. */
function validateMessagePayload(payload = {}) {
  const type = payload.messageType || 'text';
  if (!MESSAGE_TYPES.includes(type)) {
    return `messageType must be one of: ${MESSAGE_TYPES.join(', ')}`;
  }
  if (MEDIA_URL_REQUIRED.has(type) && !payload.mediaUrl) {
    return 'mediaUrl is required for media messages';
  }
  if (type === 'text' && !String(payload.text || '').trim()) {
    return 'text is required for text messages';
  }
  if (
    type === 'voice' &&
    !(Number(payload.voiceDuration) > 0) &&
    !String(payload.text || '').trim()
  ) {
    return 'voiceDuration is required for voice messages';
  }
  return null;
}

/** Validate a decoy blog post payload. */
function validateBlogPayload(payload = {}) {
  if (!String(payload.title || '').trim()) return 'title is required';
  if (!String(payload.content || '').trim()) return 'content is required';
  if (String(payload.content).length > 30000) {
    return 'content cannot exceed 30,000 characters';
  }
  if (payload.mood && !MOODS.includes(payload.mood)) {
    return `mood must be one of: ${MOODS.join(', ')}`;
  }
  if (payload.tags && !Array.isArray(payload.tags)) {
    return 'tags must be an array of strings';
  }
  return null;
}

/** Validate a profile status payload. */
function validateStatusPayload(payload = {}) {
  const type = String(payload.postType || '').toLowerCase();
  if (!STATUS_TYPES.includes(type)) {
    return `postType must be one of: ${STATUS_TYPES.join(', ')}`;
  }
  const text = String(payload.text || payload.caption || '').trim();
  if (type === 'text') {
    if (!text) return 'text is required for a text status';
  } else if (type === 'image' || type === 'video') {
    if (!payload.mediaUrl) return 'mediaUrl is required for media statuses';
  } else if (type === 'link') {
    if (!payload.linkUrl) return 'linkUrl is required for a link status';
    if (!/^https?:\/\//i.test(String(payload.linkUrl).trim())) {
      return 'linkUrl must be an http(s) URL';
    }
  }
  if (text.length > 500) return 'status text cannot exceed 500 characters';
  return null;
}

/** Validate a job payload according to its target type. */
function validatePayload(payload = {}, targetType = 'contact') {
  if (targetType === 'blog') return validateBlogPayload(payload);
  if (targetType === 'status') return validateStatusPayload(payload);
  return validateMessagePayload(payload);
}

/** Normalise a payload for storage. */
function normalizePayload(payload = {}, targetType = 'contact') {
  const base = {
    messageType: payload.messageType || 'text',
    text: payload.text || '',
    mediaUrl: payload.mediaUrl || null,
    thumbnailUrl: payload.thumbnailUrl || null,
    fileName: payload.fileName || null,
    fileSize: payload.fileSize != null ? Number(payload.fileSize) : null,
    fileMimeType: payload.fileMimeType || null,
    voiceDuration: Number(payload.voiceDuration) || 0,
    caption: payload.caption || '',
  };

  if (targetType === 'blog') {
    return {
      ...base,
      title: String(payload.title || '').trim(),
      content: String(payload.content || ''),
      mood: payload.mood || 'Reflective',
      isPublic: !!payload.isPublic,
      isDraft: !!payload.isDraft,
      tags: Array.isArray(payload.tags)
        ? payload.tags.map((t) => String(t).trim()).filter(Boolean)
        : [],
      dailyPromptText: payload.dailyPromptText || null,
    };
  }

  if (targetType === 'status') {
    return {
      ...base,
      postType: String(payload.postType || 'text').toLowerCase(),
      linkUrl: payload.linkUrl || null,
      linkTitle: payload.linkTitle || null,
    };
  }

  return base;
}

/**
 * POST /api/chat/jobs
 */
exports.createJob = async (req, res) => {
  try {
    const userId = req.user.userId;
    const {
      targetType = 'contact',
      targetId,
      payload = {},
      sendAt,
      repeat = 'none',
      tzOffsetMinutes = 0,
      sendAsUser,
    } = req.body || {};

    if (!ALL_TARGETS.has(targetType)) {
      return res
        .status(400)
        .json({ error: `targetType "${targetType}" is not available` });
    }

    const when = new Date(sendAt);
    if (!sendAt || Number.isNaN(when.getTime())) {
      return res.status(400).json({ error: 'A valid sendAt is required' });
    }
    if (when.getTime() < Date.now() - 60000) {
      return res.status(400).json({ error: 'sendAt must be in the future' });
    }

    if (!REPEATS.includes(repeat)) {
      return res
        .status(400)
        .json({ error: `repeat must be one of: ${REPEATS.join(', ')}` });
    }

    const payloadError = validatePayload(payload, targetType);
    if (payloadError) {
      return res.status(400).json({ error: payloadError });
    }

    // Blog and status auto-posts are authored by the owner and need no chat
    // recipient or bot.
    const isPost = targetType === 'blog' || targetType === 'status';
    const isGroup = targetType === 'group';

    let bot = null;
    let botResult = null;
    let resolvedTargetId = null;

    if (!isPost) {
      // Groups post as the owner, so no assistant is needed.
      if (!isGroup) {
        botResult = await botService.getOrCreateBotForUser(userId);
        bot = botResult ? botResult.bot : null;
      }

      if (targetType === 'contact') {
        if (!mongoose.Types.ObjectId.isValid(targetId)) {
          return res
            .status(400)
            .json({ error: 'A valid targetId (chatId) is required' });
        }
        const chat = await PrivateChat.findById(targetId).select(
          'participants isBotChat isGroup'
        );
        if (!chat) {
          return res
            .status(404)
            .json({ error: 'Target conversation not found' });
        }
        if (!chat.participants.some((p) => String(p) === String(userId))) {
          return res
            .status(403)
            .json({ error: 'You are not part of that conversation' });
        }
        if (chat.isGroup) {
          return res.status(400).json({
            error: 'Use targetType "group" for group conversations',
          });
        }
        if (chat.isBotChat) {
          return res.status(400).json({
            error: 'Use targetType "bot" for the Thor Bot chat',
          });
        }
        resolvedTargetId = chat._id;
      } else if (isGroup) {
        if (!mongoose.Types.ObjectId.isValid(targetId)) {
          return res.status(400).json({ error: 'A valid groupId is required' });
        }
        const group = await PrivateChat.findOne({
          _id: targetId,
          isGroup: true,
        }).select('participants');
        if (!group) {
          return res.status(404).json({ error: 'Group not found' });
        }
        if (!group.participants.some((p) => String(p) === String(userId))) {
          return res
            .status(403)
            .json({ error: 'You are not a member of that group' });
        }
        resolvedTargetId = group._id;
      } else {
        if (!bot || !botResult || !botResult.chat) {
          return res
            .status(503)
            .json({ error: 'Thor Bot is not available right now' });
        }
        resolvedTargetId = botResult.chat._id;
      }
    }

    const effectiveSendAsUser = isGroup
      ? false
      : sendAsUser === undefined
        ? !!(bot && bot.botSendAsUser)
        : !!sendAsUser;

    // A recording made in the composer arrives inline; store it like a normal
    // attachment so the job and the delivered message only carry its URL.
    const storedPayload = normalizePayload(payload, targetType);
    if (
      storedPayload.messageType === 'voice' &&
      mediaService.isDataUri(storedPayload.mediaUrl)
    ) {
      const saved = await mediaService.ingestToGridFs(storedPayload.mediaUrl, {
        req,
        filename: storedPayload.fileName || 'voice-message.m4a',
        contentType: storedPayload.fileMimeType || undefined,
      });
      if (saved) storedPayload.mediaUrl = saved.url;
    }

    const job = await ScheduledJob.create({
      userId,
      botId: bot ? bot._id : null,
      targetType,
      targetId: resolvedTargetId,
      payload: storedPayload,
      sendAsUser: effectiveSendAsUser,
      sendAt: when,
      repeat,
      tzOffsetMinutes: Number(tzOffsetMinutes) || 0,
    });

    res.status(201).json({ success: true, job: serializeJob(job) });
  } catch (error) {
    console.error('[JobController.createJob] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/jobs
 */
exports.listJobs = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { status } = req.query;
    const query = { userId };
    if (status && ['pending', 'processing', 'sent', 'failed', 'cancelled'].includes(status)) {
      query.status = status;
    }
    const jobs = await ScheduledJob.find(query)
      .sort({ sendAt: 1 })
      .limit(200);
    res.status(200).json({
      success: true,
      count: jobs.length,
      jobs: jobs.map(serializeJob),
    });
  } catch (error) {
    console.error('[JobController.listJobs] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/jobs/:id
 */
exports.getJob = async (req, res) => {
  try {
    const job = await ScheduledJob.findOne({
      _id: req.params.id,
      userId: req.user.userId,
    });
    if (!job) {
      return res.status(404).json({ error: 'Scheduled action not found' });
    }
    res.status(200).json({ success: true, job: serializeJob(job) });
  } catch (error) {
    console.error('[JobController.getJob] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * PATCH /api/chat/jobs/:id — only pending jobs can be edited.
 */
exports.updateJob = async (req, res) => {
  try {
    const job = await ScheduledJob.findOne({
      _id: req.params.id,
      userId: req.user.userId,
    });
    if (!job) {
      return res.status(404).json({ error: 'Scheduled action not found' });
    }
    if (job.status !== 'pending') {
      return res
        .status(409)
        .json({ error: 'Only pending actions can be edited' });
    }

    const { payload, sendAt, repeat, sendAsUser, tzOffsetMinutes } = req.body || {};

    if (sendAt !== undefined) {
      const when = new Date(sendAt);
      if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() - 60000) {
        return res.status(400).json({ error: 'sendAt must be a future date' });
      }
      job.sendAt = when;
    }
    if (repeat !== undefined) {
      if (!REPEATS.includes(repeat)) {
        return res.status(400).json({ error: 'Invalid repeat value' });
      }
      job.repeat = repeat;
    }
    if (sendAsUser !== undefined) {
      job.sendAsUser = !!sendAsUser;
    }
    if (tzOffsetMinutes !== undefined) {
      job.tzOffsetMinutes = Number(tzOffsetMinutes) || 0;
    }
    if (payload !== undefined) {
      const payloadError = validatePayload(payload, job.targetType);
      if (payloadError) {
        return res.status(400).json({ error: payloadError });
      }
      job.payload = normalizePayload(payload, job.targetType);
    }

    await job.save();
    res.status(200).json({ success: true, job: serializeJob(job) });
  } catch (error) {
    console.error('[JobController.updateJob] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * DELETE /api/chat/jobs/:id — cancel (soft delete, keeps history).
 */
exports.cancelJob = async (req, res) => {
  try {
    const job = await ScheduledJob.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.userId, status: 'pending' },
      { $set: { status: 'cancelled', lockedAt: null } },
      { new: true }
    );
    if (!job) {
      return res.status(404).json({
        error: 'No pending scheduled action found to cancel',
      });
    }
    res.status(200).json({
      success: true,
      message: 'Scheduled action cancelled',
      job: serializeJob(job),
    });
  } catch (error) {
    console.error('[JobController.cancelJob] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/chat/jobs/:id/run-now — deliver a pending job immediately.
 * The original schedule is preserved for repeating jobs.
 */
exports.runJobNow = async (req, res) => {
  try {
    const job = await ScheduledJob.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.userId, status: 'pending' },
      { $set: { status: 'processing', lockedAt: new Date() } },
      { new: true }
    );
    if (!job) {
      return res
        .status(404)
        .json({ error: 'No pending scheduled action found' });
    }

    try {
      const runCount = job.runCount || 0;
      await deliverJob(job, { runNonce: runCount });
      const ranAt = new Date();
      const stillRepeats = job.repeat && job.repeat !== 'none';
      await ScheduledJob.updateOne(
        { _id: job._id },
        {
          $set: {
            status: stillRepeats ? 'pending' : 'sent',
            lastRunAt: ranAt,
            lastError: '',
            lockedAt: null,
            attempts: 0,
          },
          $inc: { runCount: 1 },
        }
      );
      const fresh = await ScheduledJob.findById(job._id);
      res.status(200).json({
        success: true,
        message: 'Scheduled action sent',
        job: serializeJob(fresh),
      });
    } catch (err) {
      await ScheduledJob.updateOne(
        { _id: job._id },
        {
          $set: {
            status: 'pending',
            lockedAt: null,
            lastError: String((err && err.message) || err).slice(0, 300),
          },
        }
      );
      res.status(500).json({ error: (err && err.message) || 'Send failed' });
    }
  } catch (error) {
    console.error('[JobController.runJobNow] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/jobs/run-due — internal cron entry point (CRON_SECRET protected).
 * Mounted outside the SECRET-mode chat router in api/index.js.
 */
exports.runDue = async (req, res) => {
  try {
    const limit = Number(req.query.limit) || 25;
    const results = await schedulerService.runDueJobs({ limit });
    const sent = results.filter((r) => r.status === 'sent').length;
    const failed = results.filter((r) => r.status === 'failed').length;
    res.status(200).json({
      success: true,
      processed: results.length,
      sent,
      failed,
      results,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[JobController.runDue] Error:', error);
    res.status(500).json({ error: error.message });
  }
};