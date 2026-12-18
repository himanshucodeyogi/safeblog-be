/**
 * Thor Bot — per-account assistant provisioning.
 *
 * Every Safe Blog account gets its OWN private assistant bot ("Thor Bot").
 * The assistant is a normal `User` document flagged with `isBot: true` and
 * `botOwner: <accountId>`, so all of the existing chat plumbing (SSE, read
 * receipts, presence, reactions) keeps working unchanged. A matching
 * `PrivateChat` (flagged `isBotChat: true`) is created between the owner and
 * their bot and is always pinned to the top of the chat list.
 *
 * Provisioning is idempotent and safe to call from any read path.
 */
const mongoose = require('mongoose');
const { User, PrivateChat, Message } = require('../models');
const sseService = require('./sseService');
const fanoutService = require('./fanoutService');

const BOT_DEFAULT_NAME = 'Thor Bot';
const BOT_EMOJI_STATUS = '⚡';
const BOT_PROFILE_COLOR = 'violet';

const WELCOME_TEXT =
  "👋 Hi, I'm Thor Bot — your private assistant.\n\n" +
  'I can send messages later and remind you about things. Tell me in plain ' +
  'language — for example "remind me tomorrow 9am to call home" — and I will ' +
  'show you the details to confirm before anything is scheduled.';

/** A short random secret for the bot's (unused) PIN hashes. */
function randomPinHash() {
  return `bot-${new mongoose.Types.ObjectId().toHexString()}-${Date.now()}`;
}

/**
 * Find an existing bot for [ownerId] or create one. Returns the bot User.
 * Concurrent callers are tolerated: a duplicate-key error just re-reads.
 */
async function ensureBotUser(owner) {
  let bot = await User.findOne({ isBot: true, botOwner: owner._id });
  if (bot) return bot;

  const base =
    'thor_' + String(owner.username || 'bot').toLowerCase().slice(0, 18);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const suffix =
      attempt === 0
        ? ''
        : '_' + String(owner._id).slice(-(3 + attempt)).toLowerCase();
    const username = (base + suffix).slice(0, 30);

    try {
      bot = await User.create({
        email: `thor.${owner._id}@bot.safeblog.app`,
        username,
        displayName: BOT_DEFAULT_NAME,
        bio: 'Your private Safe Blog assistant.',
        isBot: true,
        botOwner: owner._id,
        botEnabled: true,
        botSendAsUser: false,
        botDisplayName: BOT_DEFAULT_NAME,
        emojiStatus: BOT_EMOJI_STATUS,
        profileColor: BOT_PROFILE_COLOR,
        blogPinHash: await User.hashPin(randomPinHash()),
        safePinHash: await User.hashPin(randomPinHash()),
      });
      return bot;
    } catch (err) {
      // 11000 = duplicate key (username/email already taken) — retry.
      if (err && err.code === 11000) {
        const existing = await User.findOne({ isBot: true, botOwner: owner._id });
        if (existing) return existing;
        continue;
      }
      throw err;
    }
  }
  throw new Error('Could not provision Thor Bot');
}

/** Post the assistant's one-time welcome message into a fresh bot chat. */
async function postWelcomeMessage(bot, chat, ownerId) {
  const message = await Message.create({
    chatId: chat._id,
    senderId: bot._id,
    text: WELCOME_TEXT,
    messageType: 'text',
    isRead: false,
    timestamp: new Date(),
  });

  await PrivateChat.updateOne(
    { _id: chat._id },
    {
      $set: {
        lastMessage: message._id,
        lastMessageAt: message.timestamp,
        lastMessagePreview: '👋 Hi, I\'m Thor Bot — your private assistant.',
        lastMessageSender: bot._id,
      },
    }
  );

  try {
    sseService.broadcastNewMessage(message, [ownerId, bot._id]);
  } catch (_) {
    // Real-time delivery is best-effort; the chat list will still show it.
  }
  try {
    const fanout = fanoutService.fanoutNewMessage(message, [ownerId, bot._id]);
    if (fanout && typeof fanout.catch === 'function') fanout.catch(() => {});
  } catch (_) {}
}

/**
 * Idempotently ensure the owner has a bot + bot chat.
 * Returns `{ bot, chat }` or `null` when the owner is invalid/a bot itself.
 */
async function getOrCreateBotForUser(ownerId) {
  if (!ownerId || !mongoose.Types.ObjectId.isValid(ownerId)) return null;

  const owner = await User.findById(ownerId).select(
    '_id username isBot displayName'
  );
  if (!owner || owner.isBot) return null;

  const bot = await ensureBotUser(owner);

  let chat = await PrivateChat.findOne({
    isBotChat: true,
    botOwner: owner._id,
  });

  if (!chat) {
    try {
      chat = await PrivateChat.create({
        participants: [owner._id, bot._id],
        isBotChat: true,
        botOwner: owner._id,
        folder: 'all',
        pinnedBy: [owner._id],
      });
      await postWelcomeMessage(bot, chat, owner._id);
      // Re-read so the returned chat carries the welcome preview/metadata.
      chat = await PrivateChat.findById(chat._id);
    } catch (err) {
      if (err && err.code === 11000) {
        chat = await PrivateChat.findOne({
          isBotChat: true,
          botOwner: owner._id,
        });
      } else {
        throw err;
      }
    }
  }

  return { bot, chat };
}

// Chat-list and delta-sync both "ensure" the owner's assistant on every call.
// The ensure itself is 3+ serial queries (owner, bot user, bot chat) that almost
// always find everything already in place, so remember a successful ensure for
// a few minutes per isolate. Anything that removes the bot chat must call
// forgetBotEnsured() so the next sync recreates it exactly as before.
const BOT_ENSURE_TTL_MS = 5 * 60 * 1000;
const BOT_ENSURE_MAX_ENTRIES = 5000;
const botEnsuredUntil = new Map();

async function ensureBotForUserCached(ownerId) {
  const key = String(ownerId || '');
  const until = botEnsuredUntil.get(key);
  if (until && until > Date.now()) return null;
  const result = await getOrCreateBotForUser(ownerId);
  if (result) {
    if (botEnsuredUntil.size >= BOT_ENSURE_MAX_ENTRIES) {
      botEnsuredUntil.delete(botEnsuredUntil.keys().next().value);
    }
    botEnsuredUntil.set(key, Date.now() + BOT_ENSURE_TTL_MS);
  }
  return result;
}

function forgetBotEnsured(ownerId) {
  botEnsuredUntil.delete(String(ownerId || ''));
}

/**
 * Post a one-off notice from the assistant into the owner's bot chat. Used for
 * privacy alerts (new login, self-destruct confirmations, panic-wipe notices).
 * Best-effort: returns the created message or null, never throws.
 */
async function sendBotNotice(ownerId, text, { preview, fcmTitle } = {}) {
  try {
    const body = String(text || '').trim();
    if (!body) return null;
    const result = await getOrCreateBotForUser(ownerId);
    if (!result) return null;
    const { bot, chat } = result;

    const message = await Message.create({
      chatId: chat._id,
      senderId: bot._id,
      senderName: bot.botDisplayName || bot.displayName || BOT_DEFAULT_NAME,
      text: body,
      messageType: 'text',
      isRead: false,
      timestamp: new Date(),
    });

    const previewText =
      preview || (body.length > 80 ? `${body.slice(0, 80)}...` : body);

    await PrivateChat.updateOne(
      { _id: chat._id },
      {
        $set: {
          lastMessage: message._id,
          lastMessageAt: message.timestamp,
          lastMessagePreview: previewText,
          lastMessageSender: bot._id,
        },
        $inc: { [`unreadCounts.${String(ownerId)}`]: 1 },
      }
    );

    try {
      sseService.broadcastNewMessage(message, chat.participants);
    } catch (_) {}
    try {
      const fanout = fanoutService.fanoutNewMessage(message, chat.participants);
      if (fanout && typeof fanout.catch === 'function') fanout.catch(() => {});
    } catch (_) {}

    try {
      const fcm = require('./fcmService');
      const pushTargets = require('./pushTargets');
      const owner = await User.findById(ownerId).select('fcmToken').lean();
      const tokens = await pushTargets.tokensForUser(ownerId, owner);
      await Promise.all(
        tokens.map((token) =>
          fcm
            .sendStealthNotification(token, {
              chatId: chat._id,
              messageId: message._id,
              senderName: fcmTitle || BOT_DEFAULT_NAME,
              toUserId: ownerId,
            })
            .catch(() => {})
        )
      );
    } catch (_) {}

    return message;
  } catch (err) {
    console.error('[BotService.sendBotNotice] Error:', err.message);
    return null;
  }
}

module.exports = {
  BOT_DEFAULT_NAME,
  getOrCreateBotForUser,
  ensureBotForUserCached,
  forgetBotEnsured,
  ensureBotUser,
  sendBotNotice,
};
