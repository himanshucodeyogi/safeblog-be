/**
 * Away auto-reply.
 *
 * When a message arrives for an account that is (a) offline and (b) has
 * auto-reply enabled, one automatic reply is sent back on that account's
 * behalf. A per-account cooldown (and an atomic claim) prevents reply storms,
 * and the reply is idempotent per inbound message via `clientMessageId`.
 *
 * The reply is a normal chat message authored by the recipient account, so the
 * existing SSE / fan-out / read-receipt / push pipelines deliver it unchanged.
 */
const { User, PrivateChat, Message } = require('../models');
const sseService = require('./sseService');
const fanoutService = require('./fanoutService');
const fcmService = require('./fcmService');

/**
 * @param {object} args
 * @param {import('mongoose').Document} args.chat          the conversation
 * @param {string|ObjectId}           args.senderId        who just wrote
 * @param {import('mongoose').Document} args.incomingMessage the new message
 * @returns {Promise<import('mongoose').Document|null>} the auto-reply if sent
 */
async function maybeAutoReply({ chat, senderId, incomingMessage }) {
  try {
    if (!chat || !senderId) return null;
    // Never auto-reply to an auto-reply (prevents a ping-pong loop).
    if (incomingMessage && incomingMessage.isAutoReply) return null;
    if (chat.isBotChat) return null;

    const recipientId = chat.participants.find(
      (p) => String(p) !== String(senderId)
    );
    if (!recipientId) return null;

    const recipient = await User.findById(recipientId).select(
      'autoReplyEnabled autoReplyMessage autoReplyCooldownMinutes ' +
        'autoReplyLastAt isBot isOnline onlineUntil displayName username'
    );
    if (!recipient || recipient.isBot) return null;
    if (!recipient.autoReplyEnabled) return null;

    const body = (recipient.autoReplyMessage || '').trim();
    if (!body) return null;

    const now = Date.now();

    // Only reply while the account looks offline / away.
    const onlineNow =
      recipient.isOnline &&
      (!recipient.onlineUntil || recipient.onlineUntil.getTime() > now);
    if (onlineNow) return null;

    const cooldownMs =
      Math.max(0, Number(recipient.autoReplyCooldownMinutes) || 0) * 60 * 1000;

    // Atomically claim this reply so two near-simultaneous inbound messages
    // cannot both trigger one. This also enforces the cooldown.
    const claimCutoff = new Date(now - cooldownMs);
    const claimed = await User.findOneAndUpdate(
      {
        _id: recipient._id,
        autoReplyEnabled: true,
        $or: [
          { autoReplyLastAt: null },
          { autoReplyLastAt: { $lte: claimCutoff } },
        ],
      },
      { $set: { autoReplyLastAt: new Date(now) } },
      { new: true }
    );
    if (!claimed) return null;

    const clientMessageId = incomingMessage
      ? `autoreply:${chat._id}:${incomingMessage._id}`
      : `autoreply:${chat._id}:${now}`;

    let reply;
    try {
      reply = await Message.create({
        chatId: chat._id,
        senderId: recipient._id,
        text: body,
        messageType: 'text',
        isAutoReply: true,
        isRead: false,
        clientMessageId,
        timestamp: new Date(),
      });
    } catch (err) {
      if (err && err.code === 11000) return null; // already replied to this one
      throw err;
    }

    await PrivateChat.updateOne(
      { _id: chat._id },
      {
        $set: {
          lastMessage: reply._id,
          lastMessageAt: reply.timestamp,
          lastMessagePreview:
            body.length > 80 ? body.substring(0, 80) + '...' : body,
          lastMessageSender: recipient._id,
          typingBy: null,
          typingUntil: null,
        },
        $inc: { [`unreadCounts.${String(senderId)}`]: 1 },
      }
    );

    try {
      sseService.broadcastNewMessage(reply, chat.participants);
    } catch (_) {}
    try {
      const fanout = fanoutService.fanoutNewMessage(reply, chat.participants);
      if (fanout && typeof fanout.catch === 'function') fanout.catch(() => {});
    } catch (_) {}

    // Notify the original sender that the away reply arrived.
    try {
      const pushTargets = require('./pushTargets');
      const sender = await User.findById(senderId).select('fcmToken').lean();
      const tokens = await pushTargets.tokensForUser(senderId, sender);
      await Promise.all(
        tokens.map((token) =>
          fcmService
            .sendStealthNotification(token, {
              chatId: chat._id,
              messageId: reply._id,
              senderName:
                recipient.displayName || recipient.username || 'Safe User',
              toUserId: senderId,
            })
            .catch(() => {})
        )
      );
    } catch (err) {
      console.error('[AutoReply] FCM error:', err.message);
    }

    return reply;
  } catch (err) {
    console.error('[AutoReply] Error:', err.message);
    return null;
  }
}

module.exports = { maybeAutoReply };