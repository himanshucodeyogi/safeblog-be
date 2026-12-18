/**
 * Thor Bot AI replies.
 *
 * When the owner writes in their bot chat and AI chat is enabled, the assistant
 * answers with an LLM (NVIDIA NIM) message. The reply is a normal `Message`
 * authored by the bot user, so SSE / fan-out / read receipts / push all work
 * unchanged. Idempotent per inbound message via `clientMessageId`.
 */
const { User, Message, PrivateChat } = require('../models');
const sseService = require('./sseService');
const fanoutService = require('./fanoutService');
const fcmService = require('./fcmService');
const nimService = require('./nimService');

// A very small guard window so a rapid double-tap cannot fire two generations.
const GUARD_MS = 1500;
const HISTORY_LIMIT = 20;

/**
 * @param {object} args
 * @param {import('mongoose').Document} args.chat
 * @param {string|ObjectId} args.senderId
 * @param {import('mongoose').Document} args.incomingMessage
 * @returns {Promise<import('mongoose').Document|null>}
 */
async function maybeAIReply({ chat, senderId, incomingMessage }) {
  try {
    if (!chat || !chat.isBotChat || !senderId) return null;
    if (incomingMessage && (incomingMessage.isAiReply || incomingMessage.isAutoReply)) {
      return null;
    }
    if (!nimService.isConfigured()) return null;

    const ownerId = chat.botOwner;
    if (!ownerId) return null;
    // Only the human owner should trigger a reply, never the bot.
    if (String(senderId) !== String(ownerId)) return null;

    const botId = chat.participants.find((p) => String(p) !== String(ownerId));
    if (!botId) return null;

    const [owner, bot] = await Promise.all([
      User.findById(ownerId).select('displayName username'),
      User.findById(botId).select(
        'isBot displayName botDisplayName botEnabled botAiEnabled botAiLastAt'
      ),
    ]);
    if (!bot || !bot.isBot) return null;
    if (bot.botEnabled === false || bot.botAiEnabled === false) return null;

    const now = Date.now();

    // Atomic guard: claim this turn only if the last generation is older than
    // the guard window. Prevents duplicate generations from double-sends.
    const claimed = await User.findOneAndUpdate(
      {
        _id: bot._id,
        $or: [
          { botAiLastAt: null },
          { botAiLastAt: { $lte: new Date(now - GUARD_MS) } },
        ],
      },
      { $set: { botAiLastAt: new Date(now) } },
      { new: true }
    );
    if (!claimed) return null;

    // Rebuild the conversation for the model (oldest → newest).
    const historyDocs = await Message.find({
      chatId: chat._id,
      expiresAt: null,
    })
      .sort({ timestamp: -1 })
      .limit(HISTORY_LIMIT)
      .select('senderId text messageType isAiReply timestamp')
      .lean();

    const history = historyDocs
      .reverse()
      .filter((m) => (m.text || '').trim())
      .map((m) => ({
        role: String(m.senderId) === String(botId) ? 'assistant' : 'user',
        content: m.text,
      }));

    const ownerName = owner?.displayName || owner?.username || 'there';
    const botName = bot.botDisplayName || bot.displayName || 'Thor Bot';

    let replyText = await nimService.assistantReply({
      history,
      ownerName,
      botName,
    });
    replyText = String(replyText || '').trim();
    if (!replyText) return null;
    if (replyText.length > 4000) replyText = replyText.slice(0, 4000);

    const clientMessageId = incomingMessage
      ? `ai:${chat._id}:${incomingMessage._id}`
      : `ai:${chat._id}:${now}`;

    let reply;
    try {
      reply = await Message.create({
        chatId: chat._id,
        senderId: bot._id,
        senderName: botName,
        text: replyText,
        messageType: 'text',
        isAiReply: true,
        isRead: false,
        clientMessageId,
        timestamp: new Date(),
      });
    } catch (err) {
      if (err && err.code === 11000) {
        return Message.findOne({ chatId: chat._id, clientMessageId });
      }
      throw err;
    }

    const preview =
      replyText.length > 80 ? replyText.substring(0, 80) + '...' : replyText;

    await PrivateChat.updateOne(
      { _id: chat._id },
      {
        $set: {
          lastMessage: reply._id,
          lastMessageAt: reply.timestamp,
          lastMessagePreview: preview,
          lastMessageSender: bot._id,
          typingBy: null,
          typingUntil: null,
        },
        $inc: { [`unreadCounts.${String(ownerId)}`]: 1 },
      }
    );

    try {
      sseService.broadcastNewMessage(reply, chat.participants);
    } catch (_) {}
    try {
      const fanout = fanoutService.fanoutNewMessage(reply, chat.participants);
      if (fanout && typeof fanout.catch === 'function') fanout.catch(() => {});
    } catch (_) {}

    try {
      const pushTargets = require('./pushTargets');
      const ownerDoc = await User.findById(ownerId).select('fcmToken').lean();
      const tokens = await pushTargets.tokensForUser(ownerId, ownerDoc);
      await Promise.all(
        tokens.map((token) =>
          fcmService
            .sendStealthNotification(token, {
              chatId: chat._id,
              messageId: reply._id,
              senderName: botName,
              toUserId: ownerId,
            })
            .catch(() => {})
        )
      );
    } catch (err) {
      console.error('[AIReply] FCM error:', err.message);
    }

    return reply;
  } catch (err) {
    console.error('[AIReply] Error:', err.message);
    return null;
  }
}

module.exports = { maybeAIReply };
