/**
 * Broadcast — send one message to many contacts at once.
 *
 *   POST /api/chat/broadcast
 *
 * Body:
 *   {
 *     chatIds: [ "chatId", ... ],          // 1..100 recipients
 *     payload: { messageType, text, mediaUrl, fileName, ... },
 *     sendAt?: ISO string,                 // omit => send immediately
 *     repeat?: 'none' | 'daily' | 'weekly' | 'monthly'
 *   }
 *
 * Immediate sends reuse the scheduling send engine (scheduledSendService) so
 * delivery, chat previews, unread counters, SSE and push all behave exactly
 * like a normal message. Scheduled sends create one ScheduledJob per chat that
 * the cron runner picks up.
 */
const mongoose = require('mongoose');
const { PrivateChat, ScheduledJob } = require('../models');
const { deliverJob } = require('../services/scheduledSendService');

const MESSAGE_TYPES = ['text', 'image', 'voice', 'video', 'file', 'gif'];
const MEDIA_URL_REQUIRED = new Set(['image', 'video', 'file', 'gif']);
const REPEATS = ['none', 'daily', 'weekly', 'monthly'];

function validatePayload(payload = {}) {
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
  return null;
}

function normalizePayload(payload = {}) {
  return {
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
}

/** POST /api/chat/broadcast */
exports.broadcast = async (req, res) => {
  try {
    const userId = req.user.userId;
    const {
      chatIds,
      payload = {},
      sendAt,
      repeat = 'none',
      tzOffsetMinutes = 0,
    } = req.body || {};

    if (!Array.isArray(chatIds) || chatIds.length === 0) {
      return res.status(400).json({ error: 'chatIds must be a non-empty array' });
    }
    const unique = [...new Set(chatIds.map((id) => String(id)))].filter((id) =>
      mongoose.Types.ObjectId.isValid(id)
    );
    if (unique.length === 0) {
      return res.status(400).json({ error: 'No valid chat ids provided' });
    }
    if (unique.length > 100) {
      return res
        .status(400)
        .json({ error: 'At most 100 recipients per broadcast' });
    }

    const payloadError = validatePayload(payload);
    if (payloadError) return res.status(400).json({ error: payloadError });

    if (!REPEATS.includes(repeat)) {
      return res
        .status(400)
        .json({ error: `repeat must be one of: ${REPEATS.join(', ')}` });
    }

    let when = null;
    if (sendAt !== undefined && sendAt !== null && sendAt !== '') {
      when = new Date(sendAt);
      if (Number.isNaN(when.getTime())) {
        return res.status(400).json({ error: 'sendAt must be a valid date' });
      }
      if (when.getTime() < Date.now() - 60000) {
        return res.status(400).json({ error: 'sendAt must be in the future' });
      }
    }
    const scheduled = when != null;

    const chats = await PrivateChat.find({ _id: { $in: unique } }).select(
      'participants isBotChat'
    );
    const byId = new Map(chats.map((c) => [String(c._id), c]));

    const results = [];
    let sent = 0;
    let scheduledCount = 0;
    let skipped = 0;

    for (const id of unique) {
      const chat = byId.get(id);
      if (!chat) {
        skipped++;
        results.push({ chatId: id, status: 'not_found' });
        continue;
      }
      if (chat.isBotChat) {
        skipped++;
        results.push({ chatId: id, status: 'bot_chat' });
        continue;
      }
      if (!chat.participants.some((p) => String(p) === String(userId))) {
        skipped++;
        results.push({ chatId: id, status: 'not_authorized' });
        continue;
      }

      if (scheduled) {
        const job = await ScheduledJob.create({
          userId,
          targetType: 'contact',
          targetId: chat._id,
          payload: normalizePayload(payload),
          sendAt: when,
          repeat,
          tzOffsetMinutes: Number(tzOffsetMinutes) || 0,
        });
        scheduledCount++;
        results.push({ chatId: id, status: 'scheduled', jobId: job._id });
      } else {
        try {
          await deliverJob(
            {
              _id: new mongoose.Types.ObjectId(),
              userId,
              targetType: 'contact',
              targetId: chat._id,
              payload: normalizePayload(payload),
              sendAsUser: false,
            },
            { runNonce: null }
          );
          sent++;
          results.push({ chatId: id, status: 'sent' });
        } catch (err) {
          skipped++;
          results.push({
            chatId: id,
            status: 'failed',
            error: (err && err.message) || String(err),
          });
        }
      }
    }

    res.status(scheduled ? 201 : 200).json({
      success: true,
      mode: scheduled ? 'scheduled' : 'immediate',
      recipients: unique.length,
      sent,
      scheduled: scheduledCount,
      skipped,
      results,
    });
  } catch (error) {
    console.error('[BroadcastController.broadcast] Error:', error);
    res.status(500).json({ error: error.message });
  }
};