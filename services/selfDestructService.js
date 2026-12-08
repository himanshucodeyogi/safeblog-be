/**
 * Self-destruct enforcer.
 *
 * Disappearing / self-destructing messages carry an `expiresAt`. The client
 * hides them locally when the timer runs out, but the rows (and any GridFS
 * media) must actually be erased server-side so a deleted secret can never be
 * recovered from the database. This sweep runs from the same minute-cron that
 * delivers scheduled jobs.
 */
const { Message, PrivateChat } = require('../models');
const mediaService = require('./mediaService');

/**
 * Permanently delete expired messages (and their media).
 * @returns {Promise<{purged:number, chats:number, media:number}>}
 */
async function purgeExpired({ limit = 300, now = new Date() } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 300, 1), 2000);

  const rows = await Message.find({ expiresAt: { $ne: null, $lt: now } })
    .sort({ expiresAt: 1 })
    .limit(safeLimit)
    .select('_id chatId imageMediaId fileMediaId')
    .lean();

  if (!rows.length) return { purged: 0, chats: 0, media: 0 };

  const ids = rows.map((r) => r._id);
  await Message.deleteMany({ _id: { $in: ids } });

  const mediaIds = rows
    .flatMap((r) => [r.imageMediaId, r.fileMediaId])
    .filter(Boolean);
  if (mediaIds.length) {
    try {
      await mediaService.removeMany(mediaIds);
    } catch (_) {}
  }

  // If a purged message was a chat's last message, replace the stale preview
  // so the chat list does not keep showing a secret that no longer exists.
  const chatIds = [...new Set(rows.map((r) => String(r.chatId)))];
  let chatsFixed = 0;
  for (const chatId of chatIds) {
    try {
      const chat = await PrivateChat.findById(chatId).select(
        'lastMessage lastMessagePreview'
      );
      if (!chat || !chat.lastMessage) continue;
      if (ids.some((id) => String(id) === String(chat.lastMessage))) {
        await PrivateChat.updateOne(
          { _id: chat._id },
          { $set: { lastMessagePreview: '🔥 Message self-destructed' } }
        );
        chatsFixed += 1;
      }
    } catch (_) {}
  }

  return { purged: ids.length, chats: chatsFixed, media: mediaIds.length };
}

module.exports = { purgeExpired };
