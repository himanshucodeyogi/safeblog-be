const mongoose = require('mongoose');
const {
  PrivateChat,
  Message,
  User,
  Status,
  StatusInteraction,
  CallLog,
  CallSignal,
} = require('../models');
const sseService = require('../services/sseService');
const fcmService = require('../services/fcmService');
const gifService = require('../services/gifService');
const presenceService = require('../services/presenceService');
const fanoutService = require('../services/fanoutService');
const mediaService = require('../services/mediaService');
const botService = require('../services/botService');
const autoReplyService = require('../services/autoReplyService');
const aiReplyService = require('../services/aiReplyService');
const pushPolicy = require('../services/pushPolicy');
const pushTargets = require('../services/pushTargets');
const accountActivity = require('../services/accountActivity');
const groupService = require('../services/groupService');
const privacyService = require('../services/privacyService');
const callService = require('../services/callService');
const { resolveCorsOrigin } = require('../config/cors');

// Telegram-style profile palette (must stay in sync with the Flutter app).
const PROFILE_COLOR_KEYS = [
  'coral', 'amber', 'violet', 'emerald', 'cyan', 'sky', 'rose', 'teal',
];

const USER_PUBLIC_FIELDS =
  'username displayName avatarUrl bio profileColor emojiStatus phoneNumber birthday savedMusic gifts lastActiveDate isOnline onlineUntil presenceUpdatedAt isBot botOwner botEnabled botSendAsUser botDisplayName privacy';

const REPLY_POPULATE_FIELDS =
  'text senderId imageUrl messageType fileName fileMimeType voiceDuration';

/** Snapshot text for a status reaction/comment chat bubble. */
function statusPreviewForMessage(status) {
  if (!status) return '';
  const caption = (status.text || '').trim();
  let raw;
  if (status.type === 'image' || status.type === 'video') {
    raw = caption || (status.type === 'image' ? 'Photo' : 'Video');
  } else if (status.type === 'link') {
    raw =
      (status.linkTitle || '').trim() ||
      caption ||
      (status.linkUrl || '').trim() ||
      'Video link';
  } else {
    raw = caption || 'Text status';
  }
  const clean = raw.replace(/\s+/g, ' ').trim();
  return clean.length > 100 ? `${clean.slice(0, 100)}…` : clean;
}

/**
 * Telegram-style LOCAL contact customization lookup: the override THIS viewer
 * (userId) set for the other participant. Returns null when untouched.
 */
function contactOverrideFor(chat, userId) {
  if (!chat || !chat.contactOverrides) return null;
  const found = chat.contactOverrides.find(
    (o) => o.userId && o.userId.toString() === userId.toString()
  );
  return found || null;
}

/**
 * Build the contact payload for a conversation AS SEEN BY [userId]:
 * - real profile fields (name, photo, bio, emoji status, color)
 * - effective name/initials/emoji/color after applying the viewer's local
 *   customization (custom name, emoji status, avatar color)
 * - custom* fields so the app can show/reset the current local override
 */
function buildContactView(chat, userId) {
  // Groups have no single "other" participant — the conversation header is the
  // group itself. Reuse the same shape so the mobile UI needs no special case
  // beyond the `isGroup` flag.
  if (chat.isGroup) {
    const name = chat.groupName || 'Group';
    const admins = (chat.groupAdmins || []).map((a) => String(a));
    return {
      id: chat._id,
      username: '',
      displayName: name,
      initials: name.substring(0, 2).toUpperCase(),
      avatarUrl: chat.groupAvatarUrl || '',
      bio: chat.groupDescription || '',
      emojiStatus: '',
      profileColor: '',
      realDisplayName: name,
      realEmojiStatus: '',
      realProfileColor: '',
      customName: '',
      customEmojiStatus: '',
      customProfileColor: '',
      lastSeen: null,
      isOnline: false,
      onlineUntil: null,
      onlineTtlMs: 0,
      presenceUpdatedAt: null,
      isBot: false,
      botSendAsUser: false,
      botEnabled: true,
      isGroup: true,
      memberCount: (chat.participants || []).length,
      isAdmin: admins.includes(String(userId)),
      visibility: chat.groupVisibility || 'private',
    };
  }

  const otherParticipant =
    chat.participants.find(
      (p) => p._id.toString() !== userId.toString()
    ) || chat.participants[0];

  const override = contactOverrideFor(chat, userId);

  const realName =
    otherParticipant?.displayName ||
    otherParticipant?.username ||
    'Safe User';
  const effectiveName =
    (override?.displayName && override.displayName.trim()) || realName;

  const nowMs = Date.now();
  const presence = presenceService.computeUserPresence(otherParticipant, nowMs);

  const view = {
    id: otherParticipant?._id,
    username: otherParticipant?.username || 'Unknown',
    displayName: effectiveName,
    initials: effectiveName.substring(0, 2).toUpperCase(),
    avatarUrl: otherParticipant?.avatarUrl || '',
    bio: otherParticipant?.bio || '',
    // Effective (what the viewer sees) Telegram-style customization.
    // An unset/empty custom value falls back to the contact's real value,
    // so renaming a contact keeps their real emoji status and color.
    emojiStatus:
      (override?.emojiStatus && override.emojiStatus.trim()) ||
      otherParticipant?.emojiStatus ||
      '',
    profileColor:
      override?.profileColor || otherParticipant?.profileColor || '',
    // Real profile of the contact (what everyone else sees)
    realDisplayName: realName,
    realEmojiStatus: otherParticipant?.emojiStatus || '',
    realProfileColor: otherParticipant?.profileColor || '',
    // Local-only override the viewer set for this contact
    customName: override?.displayName || '',
    customEmojiStatus: override?.emojiStatus || '',
    customProfileColor: override?.profileColor || '',
    // Presence: real-time SSE + heartbeat lease + immediate offline signal.
    lastSeen: presence.lastSeen,
    isOnline: presence.isOnline,
    onlineUntil: presence.onlineUntil,
    onlineTtlMs: presence.onlineTtlMs,
    presenceUpdatedAt:
      otherParticipant?.presenceUpdatedAt || presence.lastSeen || null,
    // Thor Bot marker: lets the app badge/pin the assistant automatically.
    isBot: !!otherParticipant?.isBot,
    botSendAsUser: !!otherParticipant?.botSendAsUser,
    botEnabled: otherParticipant?.botEnabled !== false,
    // Extra profile fields (each gated by its own audience below).
    phoneNumber: otherParticipant?.phoneNumber || '',
    birthday: otherParticipant?.birthday || '',
    savedMusic: Array.isArray(otherParticipant?.savedMusic)
      ? otherParticipant.savedMusic
      : [],
    gifts: Array.isArray(otherParticipant?.gifts) ? otherParticipant.gifts : [],
  };

  // Server-side privacy: hide the photo / bio / last seen the owner restricted,
  // so another app genuinely cannot read what was hidden.
  privacyService.redactContactView(view, otherParticipant?.privacy, userId, {
    isContact: true,
  });
  return view;
}

/**
 * User Discovery in Secret Interface (PRD Section 2)
 * Searches for users by exact or prefix username / email
 * GET /api/chat/users/search
 */
exports.searchUsers = async (req, res) => {
  try {
    const { q } = req.query;
    const currentUserId = req.user.userId;

    if (!q || q.trim().length < 2) {
      return res.status(400).json({ error: 'Search query must be at least 2 characters' });
    }

    const cleanQuery = q.trim().toLowerCase();

    // Find users by username or email, excluding current user and any
    // assistant bots (Thor Bot must never appear in discovery).
    const users = await User.find({
      _id: { $ne: currentUserId },
      isBot: { $ne: true },
      $or: [
        { username: cleanQuery },
        { email: cleanQuery },
        { username: { $regex: '^' + cleanQuery, $options: 'i' } },
      ],
    })
      .select(
        '_id username displayName avatarUrl profileColor emojiStatus phoneNumber birthday savedMusic gifts privacy'
      )
      .limit(50);

    // Hide a profile photo from people the owner restricted, and never leak
    // the raw privacy document to clients. Also hide accounts whose "Who can
    // send me messages" audience does not allow this viewer (e.g. Nobody,
    // blocked, never-share) so they never show up in search results.
    const contactIds = await privacyService.contactIdsFor(
      currentUserId,
      users.map((u) => u._id)
    );
    const discoverable = users
      .filter((u) => {
        const isContact = contactIds.has(u._id.toString());
        return privacyService.canMessage(u.privacy, currentUserId, {
          isContact,
        });
      })
      .slice(0, 20);
    const serialized = discoverable.map((u) => {
      const obj = typeof u.toObject === 'function' ? u.toObject() : { ...u };
      const isContact = contactIds.has(u._id.toString());
      privacyService.redactContactView(obj, u.privacy, currentUserId, {
        isContact,
      });
      delete obj.privacy;
      return obj;
    });

    res.status(200).json({ success: true, count: serialized.length, users: serialized });
  } catch (error) {
    console.error('[ChatController.searchUsers] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** Id of a reference that may be populated (a document) or raw (an ObjectId). */
function refId(value) {
  if (!value) return '';
  return (value._id || value).toString();
}

/**
 * The viewer's "Clear history" point for this chat, or null.
 *
 * Clearing is delete-for-me, so the point is per participant: messages at or
 * before it are hidden from that viewer only.
 */
function clearPointFor(chat, userId) {
  if (!chat || !Array.isArray(chat.clearedFor)) return null;
  const uid = userId.toString();
  let latest = null;
  for (const entry of chat.clearedFor) {
    if (!entry || refId(entry.userId) !== uid) continue;
    const at = entry.at ? new Date(entry.at) : null;
    if (at && !Number.isNaN(at.getTime()) && (!latest || at > latest)) latest = at;
  }
  return latest;
}

/** True when the viewer deleted this conversation (hidden from their list). */
function isDeletedFor(chat, userId) {
  if (!chat || !Array.isArray(chat.deletedFor)) return false;
  const uid = userId.toString();
  return chat.deletedFor.some((e) => e && refId(e.userId) === uid);
}

/**
 * Filter fragment that hides conversations the viewer deleted. Array-of-subdocs
 * idiom: no element of `deletedFor` may reference the viewer.
 */
function notDeletedFor(userId) {
  return { 'deletedFor.userId': { $ne: new mongoose.Types.ObjectId(userId) } };
}

/** Set/refresh one per-viewer entry in an array-of-subdocs field. */
function setViewerStamp(list, userId, at = new Date()) {
  const uid = userId.toString();
  const next = (Array.isArray(list) ? list : [])
    .filter((e) => e && refId(e.userId) !== uid)
    .map((e) => ({ userId: e.userId, at: e.at }));
  next.push({ userId, at });
  return next;
}

/** Remove one viewer's entry from an array-of-subdocs field. */
function clearViewerStamp(list, userId) {
  const uid = userId.toString();
  return (Array.isArray(list) ? list : [])
    .filter((e) => e && refId(e.userId) !== uid)
    .map((e) => ({ userId: e.userId, at: e.at }));
}

/**
 * Load a conversation the caller must belong to.
 * Returns `{ chat }` or `{ error: { status, message } }`.
 */
async function requireParticipant(chatId, userId) {
  const chat = await PrivateChat.findById(chatId);
  if (!chat) {
    return { error: { status: 404, message: 'Conversation not found' } };
  }
  if (!chat.participants.some((p) => p.toString() === userId.toString())) {
    return { error: { status: 403, message: 'Not authorized in this conversation' } };
  }
  return { chat };
}

function formatConversationForUser(chat, userId) {
  // unreadCounts is a Map field. With .lean() it arrives as a plain
  // object instead of a Map — support both shapes.
  const unreadCount = chat.unreadCounts
    ? (chat.unreadCounts.get
        ? chat.unreadCounts.get(userId.toString()) || 0
        : chat.unreadCounts[userId.toString()] || 0)
    : 0;

  const isMuted =
    chat.mutedBy &&
    chat.mutedBy.some((m) => m.toString() === userId.toString());
  const isPinned =
    chat.pinnedBy &&
    chat.pinnedBy.some((p) => p.toString() === userId.toString());
  const isArchived =
    chat.archivedBy &&
    chat.archivedBy.some((p) => p.toString() === userId.toString());

  // Live typing flag (only while TTL unexpired and set by the OTHER user)
  // so the chat list can show "typing..." cross-instance, without SSE.
  const otherTypingUntil =
    chat.typingBy &&
    chat.typingUntil &&
    chat.typingUntil > new Date() &&
    chat.typingBy.toString() !== userId.toString()
      ? chat.typingUntil
      : null;

  // Messages the viewer cleared stay hidden until a newer one arrives, so the
  // cached (shared) preview must not leak back into their list.
  const clearedAt = clearPointFor(chat, userId);
  const lastMessageAt = chat.lastMessageAt ? new Date(chat.lastMessageAt) : null;
  const previewCleared =
    !!clearedAt && !!lastMessageAt && lastMessageAt <= clearedAt;

  return {
    id: chat._id,
    contact: buildContactView(chat, userId),
    lastMessage: {
      id: previewCleared ? null : chat.lastMessage?._id || null,
      preview: previewCleared
        ? ''
        : chat.lastMessagePreview || chat.lastMessage?.text || '',
      timestamp: previewCleared ? clearedAt : chat.lastMessageAt,
      isOutgoing:
        !previewCleared &&
        chat.lastMessageSender?.toString() === userId.toString(),
      isRead: previewCleared ? true : chat.lastMessage?.isRead || false,
    },
    unreadCount,
    isMuted,
    isPinned: !!isPinned,
    isArchived: !!isArchived,
    isBotChat: !!chat.isBotChat,
    isGroup: !!chat.isGroup,
    contactIsTyping: !!otherTypingUntil,
    contactTypingUntil: otherTypingUntil || null,
    selfDestructTimer: chat.selfDestructTimer || 0,
    folder: chat.folder,
    updatedAt: chat.updatedAt,
  };
}

/**
 * An empty 1:1 conversation (never had a message) that the viewer's own
 * "Who can send me messages" audience no longer allows the other person to
 * message them in. Such ghost chats used to appear in the chat list when
 * someone opened a conversation and then hit the MESSAGES_BLOCKED wall.
 */
function isHiddenEmptyChatForViewer(chat, userId) {
  if (!chat || chat.isGroup || chat.isBotChat) return false;
  // `lastMessageAt` defaults to creation time, so "never had a message" is
  // identified by the absent last-message reference/preview instead.
  if (
    chat.lastMessage ||
    (typeof chat.lastMessagePreview === 'string' &&
      chat.lastMessagePreview.trim().length > 0)
  ) {
    return false;
  }
  if (!Array.isArray(chat.participants)) return false;
  const uid = userId.toString();
  const me = chat.participants.find((p) => p && refId(p) === uid);
  const other = chat.participants.find((p) => p && refId(p) !== uid);
  if (!me || !other) return false;
  if (me.isBot || other.isBot) return false;
  return !privacyService.canMessage(me.privacy, refId(other), {
    isContact: true,
  });
}

function getConfiguredBackendNodes() {
  const raw = process.env.BACKEND_NODES || '';
  if (!raw.trim()) return [];
  return raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => /^https?:\/\//i.test(s));
}

/**
 * Get Telegram-Style Conversations List (Screenshots 11 & 13)
 * GET /api/chat/conversations
 */
exports.getConversations = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { folder, archived } = req.query;

    // Ensure this account has its Thor Bot + bot chat (idempotent, best-effort).
    try {
      await botService.ensureBotForUserCached(userId);
    } catch (botErr) {
      console.error('[ChatController.getConversations] Bot ensure failed:', botErr.message);
    }

    const query = {
      participants: userId,
      // A conversation the viewer deleted stays hidden (delete-for-me) until
      // the other side sends something new.
      ...notDeletedFor(userId),
    };

    if (archived === 'true') {
      query.archivedBy = userId;
    } else {
      query.archivedBy = { $ne: userId };
    }

    if (folder && folder !== 'all') {
      query.folder = folder;
    }

    const chats = await PrivateChat.find(query)
      .populate('participants', USER_PUBLIC_FIELDS)
      // Fetch only preview-relevant fields for lastMessage. fileUrl/imageUrl
      // can hold multi-MB base64 payloads that the chat list never renders —
      // sending them made the list response huge (slow to load on mobile).
      .populate(
        'lastMessage',
        'text senderId isRead messageType fileName fileSize timestamp'
      )
      .sort({ lastMessageAt: -1 })
      .lean();

    const totalArchived = await PrivateChat.countDocuments({
      participants: userId,
      archivedBy: userId,
      ...notDeletedFor(userId),
    });

    // Sort: Thor Bot first, then pinned chats, then by last message timestamp
    chats.sort((a, b) => {
      if (a.isBotChat && !b.isBotChat) return -1;
      if (!a.isBotChat && b.isBotChat) return 1;
      const aPinned = a.pinnedBy && a.pinnedBy.some((p) => p.toString() === userId.toString());
      const bPinned = b.pinnedBy && b.pinnedBy.some((p) => p.toString() === userId.toString());
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      return new Date(b.lastMessageAt) - new Date(a.lastMessageAt);
    });

    // Format chat list for Telegram-style UI (skipping empty ghost chats that
    // the viewer's messaging privacy now blocks).
    const formattedChats = chats
      .filter((chat) => !isHiddenEmptyChatForViewer(chat, userId))
      .map((chat) => formatConversationForUser(chat, userId));

    res.status(200).json({
      success: true,
      count: formattedChats.length,
      archivedCount: totalArchived,
      conversations: formattedChats,
    });
  } catch (error) {
    console.error('[ChatController.getConversations] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Unified Delta Sync for Local-First Mobile Storage & Notification-Triggered Fetch
 * GET /api/chat/sync?since=<ISO>&chatId=<optional>&limit=<optional>
 *
 * Returns in ONE lightweight round-trip:
 *  - conversations (active + archived metadata, no base64 blobs)
 *  - messages created or updated (read receipts, edits, reactions) since `since`
 *  - clearedChats & deletedMessages tombstones since `since`
 *  - serverTime cursor for the next delta sync
 *  - optional `nodes` list if BACKEND_NODES is configured
 */
exports.syncDelta = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { since, chatId, limit = 200 } = req.query;
    accountActivity.touch(userId);
    const parsedLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
    const now = new Date();

    // Ensure this account has its Thor Bot + bot chat (idempotent, best-effort).
    try {
      await botService.ensureBotForUserCached(userId);
    } catch (botErr) {
      console.error('[ChatController.syncDelta] Bot ensure failed:', botErr.message);
    }

    const chatQuery = { participants: userId, ...notDeletedFor(userId) };
    if (chatId && mongoose.Types.ObjectId.isValid(chatId)) {
      chatQuery._id = chatId;
    }

    const chats = await PrivateChat.find(chatQuery)
      .populate('participants', USER_PUBLIC_FIELDS)
      .populate(
        'lastMessage',
        'text senderId isRead messageType fileName fileSize timestamp'
      )
      .sort({ lastMessageAt: -1 })
      .lean();

    chats.sort((a, b) => {
      if (a.isBotChat && !b.isBotChat) return -1;
      if (!a.isBotChat && b.isBotChat) return 1;
      const aPinned = a.pinnedBy && a.pinnedBy.some((p) => p.toString() === userId.toString());
      const bPinned = b.pinnedBy && b.pinnedBy.some((p) => p.toString() === userId.toString());
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      return new Date(b.lastMessageAt) - new Date(a.lastMessageAt);
    });

    const visibleChats = chats.filter(
      (chat) => !isHiddenEmptyChatForViewer(chat, userId)
    );
    const chatIds = visibleChats.map((c) => c._id);
    const formattedChats = visibleChats.map((chat) =>
      formatConversationForUser(chat, userId)
    );
    const archivedCount = formattedChats.filter((c) => c.isArchived).length;

    let messages = [];
    const clearedChats = [];
    const deletedMessages = [];

    const sinceDate = since ? new Date(since) : null;
    const hasValidSince = sinceDate && !Number.isNaN(sinceDate.getTime());

    if (chatIds.length > 0) {
      // Purge expired self-destructing messages across user's chats
      const expiredRows = await Message.find({
        chatId: { $in: chatIds },
        expiresAt: { $ne: null, $lt: now },
      })
        .select('imageMediaId fileMediaId')
        .lean();
      if (expiredRows.length > 0) {
        await Message.deleteMany({
          chatId: { $in: chatIds },
          expiresAt: { $ne: null, $lt: now },
        });
        await mediaService.removeMany(
          expiredRows
            .flatMap((m) => [m.imageMediaId, m.fileMediaId])
            .filter(Boolean)
        );
      }

      if (hasValidSince) {
        // 1s overlap prevents missing writes that occurred in the same millisecond
        // as the previous serverTime cursor; client upserts idempotently by _id.
        const querySince = new Date(sinceDate.getTime() - 1000);

        messages = await Message.find({
          chatId: { $in: chatIds },
          $or: [
            { updatedAt: { $gt: querySince } },
            { timestamp: { $gt: querySince } },
          ],
        })
          .populate('replyTo', REPLY_POPULATE_FIELDS)
          .sort({ timestamp: 1 })
          .limit(parsedLimit)
          .lean();

        // Per-viewer clear points: messages the caller cleared must not come
        // back through a delta sync (the other participant still has them).
        const clearPoints = new Map();

        for (const chat of chats) {
          const clearedAt = clearPointFor(chat, userId);
          if (clearedAt) clearPoints.set(chat._id.toString(), clearedAt);
          if (clearedAt && clearedAt > querySince) {
            clearedChats.push({
              chatId: chat._id.toString(),
              clearedAt: clearedAt.toISOString(),
            });
          }
          if (Array.isArray(chat.deletedMessages)) {
            for (const d of chat.deletedMessages) {
              if (d && d.messageId && d.deletedAt && new Date(d.deletedAt) > querySince) {
                deletedMessages.push({
                  chatId: chat._id.toString(),
                  messageId: d.messageId.toString(),
                  deletedAt: new Date(d.deletedAt).toISOString(),
                });
              }
            }
          }
        }

        if (clearPoints.size > 0) {
          messages = messages.filter((m) => {
            const clearedAt = clearPoints.get(m.chatId.toString());
            return !clearedAt || new Date(m.timestamp) > clearedAt;
          });
        }
      }
    }

    res.status(200).json({
      success: true,
      serverTime: now.toISOString(),
      archivedCount,
      conversations: formattedChats,
      messages,
      clearedChats,
      deletedMessages,
      nodes: getConfiguredBackendNodes(),
    });
  } catch (error) {
    console.error('[ChatController.syncDelta] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Typing Indicator Signal
 * POST /api/chat/conversations/:chatId/typing
 * Body: { typing: true|false }
 * Called (throttled) while the user composes; sets a short TTL flag on the
 * chat and pushes a real-time SSE event to the other participant so their
 * app bar shows "typing...". Stops are broadcast when a message is sent.
 */
exports.signalTyping = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { chatId } = req.params;
    const typing = req.body?.typing === true;

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }
    const isParticipant = chat.participants.some(
      (p) => p.toString() === userId.toString()
    );
    if (!isParticipant) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const until = typing ? new Date(Date.now() + 5000) : null;
    chat.typingBy = typing ? userId : null;
    chat.typingUntil = until;
    await chat.save();

    // Real-time push (same-instance instant; db-sync + delta poll cover the
    // cross-instance serverless case).
    sseService.broadcastTyping(
      {
        chatId: chat._id,
        userId,
        typing,
        until,
      },
      chat.participants
    );

    res.status(200).json({ success: true, typing, until });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Presence Heartbeat
 * PATCH /api/chat/presence/heartbeat
 * Called by the app every ~15s while it is open; keeps onlineUntil &
 * lastActiveDate fresh and broadcasts online transitions in real time.
 */
exports.heartbeatPresence = async (req, res) => {
  try {
    accountActivity.touch(req.user.userId);
    const { clientId = '', clientTs = 0 } = req.body || {};
    const result = await presenceService.markUserOnline(req.user.userId, {
      clientId: typeof clientId === 'string' ? clientId : '',
      clientTs: Number(clientTs) || 0,
    });
    res.status(200).json({
      success: true,
      isOnline: result?.isOnline ?? true,
      onlineUntil: result?.onlineUntil || null,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Immediate Offline Presence Signal
 * POST / PATCH /api/chat/presence/offline
 * Called immediately when the user closes/backgrounds the app, switches to
 * Decoy mode, or locks the passcode so contacts see offline in real time.
 */
exports.offlinePresence = async (req, res) => {
  try {
    const { clientId = '', clientTs = 0 } = req.body || {};
    const result = await presenceService.markUserOffline(req.user.userId, {
      clientId: typeof clientId === 'string' ? clientId : '',
      clientTs: Number(clientTs) || 0,
    });
    res.status(200).json({
      success: true,
      isOnline: result?.isOnline ?? false,
      ignored: !!result?.ignored,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get or Create 1-on-1 Conversation
 * POST /api/chat/conversations
 */
exports.getOrCreateConversation = async (req, res) => {
  try {
    const currentUserId = req.user.userId;
    const { recipientId } = req.body;

    if (!recipientId) {
      return res.status(400).json({ error: 'recipientId is required' });
    }

    if (currentUserId.toString() === recipientId.toString()) {
      return res.status(400).json({ error: 'Cannot create a chat with yourself' });
    }

    // Verify recipient exists
    const recipient = await User.findById(recipientId);
    if (!recipient) {
      return res.status(404).json({ error: 'Recipient user not found' });
    }

    // Check if conversation already exists between these 2 users
    let chat = await PrivateChat.findOne({
      participants: { $all: [currentUserId, recipientId], $size: 2 },
      isGroup: { $ne: true },
    }).populate('participants', USER_PUBLIC_FIELDS);

    // Respect the recipient's "Who can send me messages" audience before
    // creating a brand-new conversation. Existing conversations stay open so
    // history remains readable; sendMessage enforces the audience per message.
    if (!chat && recipient.isBot !== true) {
      const allowed = privacyService.canMessage(
        recipient.privacy,
        currentUserId,
        { isContact: false }
      );
      if (!allowed) {
        return res.status(403).json({
          success: false,
          error: 'This person does not accept messages from you.',
          code: 'MESSAGES_BLOCKED',
        });
      }
    }

    if (!chat) {
      const me = await User.findById(currentUserId).select(
        'defaultSelfDestructSeconds'
      );
      chat = await PrivateChat.create({
        participants: [currentUserId, recipientId],
        unreadCounts: new Map(),
        selfDestructTimer: me?.defaultSelfDestructSeconds || 0,
      });
      chat = await chat.populate('participants', USER_PUBLIC_FIELDS);
    }

    // Opening the conversation explicitly brings it back for THIS user if they
    // had deleted it. The other participant's copy is left untouched.
    if (isDeletedFor(chat, currentUserId)) {
      chat.deletedFor = clearViewerStamp(chat.deletedFor, currentUserId);
      await chat.save();
    }

    // Never return the raw populated participant docs (they carry privacy and
    // presence fields); serialize with the same redaction as the chat list.
    const chatObj = typeof chat.toObject === 'function' ? chat.toObject() : chat;
    const formatted = formatConversationForUser(chatObj, currentUserId);
    res.status(200).json({
      success: true,
      conversation: { ...formatted, _id: chat._id },
    });
  } catch (error) {
    console.error('[ChatController.getOrCreateConversation] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Telegram-style LOCAL contact customization for one conversation
 * PUT /api/chat/conversations/:chatId/contact-profile
 * Body (all optional; only provided fields change):
 *   { displayName, emojiStatus, profileColor }  — local-only overrides
 *   { reset: true }                             — clear all overrides
 * The contact's REAL profile is never touched — only this viewer sees the
 * custom name / emoji / color. Returns the effective contact view.
 */
exports.updateContactProfile = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    const chat = await PrivateChat.findById(chatId).populate(
      'participants',
      USER_PUBLIC_FIELDS
    );
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    const isParticipant = chat.participants.some(
      (p) => p._id.toString() === userId.toString()
    );
    if (!isParticipant) {
      return res.status(403).json({ error: 'Access denied to this conversation' });
    }

    // Keep only the OTHER participants' overrides; this call only manages the
    // caller's own local customization of their contact.
    chat.contactOverrides = (chat.contactOverrides || []).filter(
      (o) => o.userId && o.userId.toString() !== userId.toString()
    );

    if (req.body?.reset === true) {
      await chat.save();
      return res.status(200).json({
        success: true,
        message: 'Contact customization reset',
        reset: true,
        contact: buildContactView(chat, userId),
      });
    }

    const { displayName, emojiStatus, profileColor } = req.body || {};
    const override = { userId };

    if (displayName !== undefined) {
      const name = String(displayName).trim();
      if (name.length > 64) {
        return res.status(400).json({ error: 'Name cannot exceed 64 characters' });
      }
      if (name) override.displayName = name;
    }

    if (emojiStatus !== undefined) {
      const emoji = String(emojiStatus).trim();
      if ([...emoji].length > 4) {
        return res.status(400).json({ error: 'Emoji status is too long' });
      }
      override.emojiStatus = emoji;
    }

    if (profileColor !== undefined) {
      const color = String(profileColor).trim();
      if (color && !PROFILE_COLOR_KEYS.includes(color)) {
        return res.status(400).json({ error: 'Invalid profile color' });
      }
      override.profileColor = color;
    }

    chat.contactOverrides.push(override);
    await chat.save();

    res.status(200).json({
      success: true,
      message: 'Contact customized successfully',
      reset: false,
      contact: buildContactView(chat, userId),
    });
  } catch (error) {
    console.error('[ChatController.updateContactProfile] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get Messages in Conversation (Screenshots 12 & 14)
 * GET /api/chat/conversations/:chatId/messages
 */
exports.getMessages = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;
    const { limit = 50, before, since, markRead = 'true' } = req.query;

    // The expired-message lookup only needs chatId, so it runs in the same
    // round trip as the chat load. Its result is ignored (read-only, nothing is
    // deleted) unless the caller turns out to be a participant.
    const expiredLookup = Promise.resolve(
      Message.find({
        chatId,
        expiresAt: { $ne: null, $lt: new Date() },
      })
        .select('imageMediaId fileMediaId')
        .lean()
    );
    expiredLookup.catch(() => {});
    const [chat, expiredRows] = await Promise.all([
      PrivateChat.findById(chatId),
      expiredLookup,
    ]);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    // Verify participant
    const isParticipant = chat.participants.some(
      (p) => p.toString() === userId.toString()
    );
    if (!isParticipant) {
      return res.status(403).json({ error: 'Access denied to this conversation' });
    }

    // Auto-purge any expired self-destructing messages (and their GridFS media)
    if (expiredRows.length > 0) {
      await Message.deleteMany({
        chatId,
        expiresAt: { $ne: null, $lt: new Date() },
      });
      await mediaService.removeMany(
        expiredRows.flatMap((m) => [m.imageMediaId, m.fileMediaId]).filter(Boolean)
      );
    }

    const messageQuery = { chatId };
    // Delete-for-me: messages this viewer cleared never come back.
    const clearedAt = clearPointFor(chat, userId);
    if (clearedAt) {
      messageQuery.timestamp = { $gt: clearedAt };
    }
    let chronological;

    if (since) {
      const sinceDate = new Date(since);
      // Delta fetch must also redeliver messages whose READ state changed:
      // 1) brand-new messages (timestamp > since)
      // 2) our OWN messages still marked unread — they keep coming back
      //    until the other side reads them, so blue ticks never get stuck
      //    even when SSE read-receipts are missed.
      messageQuery.$or = [
        { timestamp: { $gt: sinceDate } },
        { senderId: userId, isRead: false },
      ];
      chronological = await Message.find(messageQuery)
        .populate('replyTo', REPLY_POPULATE_FIELDS)
        .sort({ timestamp: 1 })
        .limit(Number(limit))
        .lean();
    } else {
      if (before) {
        messageQuery.timestamp = {
          ...(messageQuery.timestamp || {}),
          $lt: new Date(before),
        };
      }

      const descMessages = await Message.find(messageQuery)
        .populate('replyTo', REPLY_POPULATE_FIELDS)
        .sort({ timestamp: -1 })
        .limit(Number(limit))
        .lean();

      // Reverse to chronological order (earliest to latest)
      chronological = descMessages.reverse();
    }

    // Mark unread messages received from the other user as read.
    // Export / preview callers can pass markRead=false to keep unread state.
    const unreadMessageIds = chronological
      .filter((m) => m.senderId.toString() !== userId.toString() && !m.isRead)
      .map((m) => m._id);

    // The three trailing lookups (read-marking, pinned message, contact
    // presence) are independent of each other, so they run concurrently
    // instead of as four serial round trips.
    const markReadTask = (async () => {
      if (markRead === 'false' || unreadMessageIds.length === 0) return;
      const readNow = new Date();
      await Message.updateMany(
        { _id: { $in: unreadMessageIds } },
        { $set: { isRead: true, readAt: readNow, updatedAt: readNow } }
      );

      // Reset unread count for current user
      if (chat.unreadCounts) {
        chat.unreadCounts.set(userId.toString(), 0);
        await chat.save();
      }

      // Broadcast read receipt via SSE to other participant
      sseService.broadcastReadReceipt(
        {
          chatId,
          readBy: userId,
          messageIds: unreadMessageIds,
          timestamp: new Date().toISOString(),
        },
        chat.participants
      );
    })();

    const pinnedTask = chat.pinnedMessage
      ? Promise.resolve(
          Message.findById(chat.pinnedMessage).populate(
            'replyTo',
            REPLY_POPULATE_FIELDS
          )
        )
      : Promise.resolve(null);

    // Live typing flag (cross-instance fallback for the SSE push): only
    // meaningful while the flag is unexpired and set by the OTHER user.
    const otherIsTyping =
      chat.typingBy &&
      chat.typingUntil &&
      chat.typingUntil > new Date() &&
      chat.typingBy.toString() !== userId.toString()
        ? { userId: chat.typingBy.toString(), until: chat.typingUntil }
        : null;

    const otherParticipantId = Array.isArray(chat.participants)
      ? chat.participants.find((p) => p && p.toString() !== userId.toString())
      : null;
    const presenceTask = (async () => {
      let contactPresence = null;
      if (!chat.isGroup && otherParticipantId && User && typeof User.findById === 'function') {
      try {
        const q = User.findById(otherParticipantId);
        const selected =
          typeof q.select === 'function'
            ? q.select(
                'lastActiveDate isOnline onlineUntil presenceUpdatedAt privacy'
              )
            : q;
        const otherUser =
          typeof selected.lean === 'function' ? await selected.lean() : await selected;
        if (otherUser) {
          const nowMs = Date.now();
          const presence = presenceService.computeUserPresence(otherUser, nowMs);
          contactPresence = privacyService.redactPresence(
            presenceService.buildPresencePayload(
              otherParticipantId,
              presence,
              nowMs
            ),
            otherUser.privacy,
            userId,
            { isContact: true }
          );
        }
      } catch (_) {}
      }
      return contactPresence;
    })();

    const [, pinnedMsg, contactPresence] = await Promise.all([
      markReadTask,
      pinnedTask,
      presenceTask,
    ]);

    res.status(200).json({
      success: true,
      count: chronological.length,
      messages: chronological,
      pinnedMessage: pinnedMsg,
      selfDestructTimer: chat.selfDestructTimer || 0,
      typingIndicator: otherIsTyping,
      contactPresence,
    });
  } catch (error) {
    console.error('[ChatController.getMessages] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Send Message & SSE Real-Time Broadcast (Screenshots 12 & 14)
 * POST /api/chat/messages
 */
exports.sendMessage = async (req, res) => {
  try {
    const senderId = req.user.userId;
    const {
      chatId,
      text = '',
      imageUrl,
      fileUrl,
      fileName,
      fileSize,
      fileMimeType,
      replyTo,
      messageType = 'text',
      voiceDuration = 0,
      clientMessageId,
      statusId,
      statusAction,
      statusReaction,
      statusComment,
    } = req.body;

    const trimmedText = typeof text === 'string' ? text.trim() : '';

    if (!chatId || (!trimmedText && !imageUrl && !fileUrl && messageType !== 'voice')) {
      return res.status(400).json({ error: 'chatId and either text, imageUrl, fileUrl or voice are required' });
    }

    // A gif message always carries its animated payload in imageUrl.
    if (messageType === 'gif' && !imageUrl) {
      return res.status(400).json({ error: 'gif messages require an imageUrl' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    // Verify sender is participant
    const isParticipant = chat.participants.some(
      (p) => p.toString() === senderId.toString()
    );
    if (!isParticipant) {
      return res.status(403).json({ error: 'Not authorized in this conversation' });
    }

    const isGroup = !!chat.isGroup;

    // Group moderation + denormalised sender name. The name is stored on the
    // message so group bubbles can label each sender without populating the
    // whole member list.
    let senderName = '';
    if (isGroup) {
      const senderDoc = await User.findById(senderId).select('displayName username');
      senderName = String(
        senderDoc?.displayName || senderDoc?.username || req.user.username || ''
      ).slice(0, 100);

      const mod = groupService.moderateOutgoing({
        chat,
        text: trimmedText,
        isAdmin: groupService.isAdmin(chat, senderId),
      });
      if (!mod.ok) {
        return res.status(403).json({ error: mod.error, code: mod.code });
      }
    }

    const recipientId = chat.participants.find(
      (p) => p.toString() !== senderId.toString()
    );
    const recipientIdStr = recipientId ? recipientId.toString() : '';

    // Idempotency lookup for multi-server failover retries. It only needs
    // (chatId, senderId, clientMessageId), so it starts now and overlaps the
    // recipient privacy lookup below instead of waiting behind it.
    const cleanClientMsgId =
      typeof clientMessageId === 'string' && clientMessageId.trim().length > 0
        ? clientMessageId.trim()
        : null;
    const dedupeLookup =
      cleanClientMsgId && typeof Message.findOne === 'function'
        ? Promise.resolve(
            Message.findOne({
              chatId,
              senderId,
              clientMessageId: cleanClientMsgId,
            }).populate('replyTo', REPLY_POPULATE_FIELDS)
          )
        : Promise.resolve(null);
    // Early returns below (403/404/400) must not leave this rejecting unhandled;
    // the await further down still surfaces a real failure.
    dedupeLookup.catch(() => {});

    // Privacy: respect the recipient's "Who can send me messages / voice
    // messages" audience. Participants of this chat always count as contacts,
    // so only an explicit "Nobody" (without an always-share exception) blocks.
    if (!isGroup && recipientId && typeof User.findById === 'function') {
      const recipient = await User.findById(recipientId).select('privacy isBot');
      if (recipient && recipient.isBot !== true) {
        const voice = messageType === 'voice';
        const allowed = privacyService.canMessage(recipient.privacy, senderId, {
          isContact: true,
          voice,
        });
        if (!allowed) {
          return res.status(403).json({
            success: false,
            error: voice
              ? 'This person does not accept voice messages from you.'
              : 'This person does not accept messages from you.',
            code: voice ? 'VOICE_MESSAGES_BLOCKED' : 'MESSAGES_BLOCKED',
          });
        }
      }
    }

    // Optional status context: a reaction/comment on the OTHER participant's
    // profile status. Only meaningful in a 1-on-1 chat.
    let statusContext = null;
    if (!isGroup && (statusId || statusAction)) {
      if (!statusId || !mongoose.Types.ObjectId.isValid(statusId)) {
        return res.status(400).json({ error: 'A valid statusId is required' });
      }

      const status = await Status.findById(statusId);
      if (!status) {
        return res.status(404).json({ error: 'Status no longer available' });
      }
      if (!recipientId || status.user.toString() !== recipientId.toString()) {
        return res.status(403).json({
          error: 'You can only react to the other person\'s status',
        });
      }

      const action =
        typeof statusAction === 'string'
          ? statusAction.trim().toLowerCase()
          : '';
      if (action !== 'reaction' && action !== 'comment') {
        return res.status(400).json({
          error: 'statusAction must be either reaction or comment',
        });
      }

      const emoji =
        typeof statusReaction === 'string' ? statusReaction.trim() : '';
      const comment =
        typeof statusComment === 'string' ? statusComment.trim() : '';

      if (action === 'reaction' && (!emoji || emoji.length > 10)) {
        return res.status(400).json({
          error: 'A valid reaction emoji is required',
        });
      }
      if (action === 'comment' && (!comment || comment.length > 500)) {
        return res.status(400).json({
          error: 'A comment between 1 and 500 characters is required',
        });
      }

      statusContext = {
        status,
        action,
        emoji: action === 'reaction' ? emoji : '',
        comment: action === 'comment' ? comment : '',
      };
    }

    // Idempotency check result (query started above).
    {
      const existing = await dedupeLookup;
      if (existing) {
        return res.status(201).json({
          success: true,
          message: existing,
          deduplicated: true,
        });
      }
    }

    // Calculate self-destruct expiry if enabled
    let expiresAt = null;
    if (chat.selfDestructTimer && chat.selfDestructTimer > 0) {
      expiresAt = new Date(Date.now() + chat.selfDestructTimer * 1000);
    }

    // Offload any inline base64 attachment to GridFS so multi-MB media no
    // longer counts against MongoDB's 16 MB per-document limit. The message
    // keeps a signed media URL; the raw bytes live in the media.* collections.
    let finalImageUrl = imageUrl || null;
    let finalFileUrl = fileUrl || null;
    let imageMediaId = null;
    let fileMediaId = null;
    let finalFileSize = fileSize != null ? Number(fileSize) : null;
    try {
      if (mediaService.isDataUri(finalImageUrl)) {
        const savedImage = await mediaService.ingestToGridFs(finalImageUrl, {
          req,
          filename:
            fileName || (messageType === 'gif' ? 'animation.gif' : 'photo.jpg'),
        });
        if (savedImage) {
          finalImageUrl = savedImage.url;
          imageMediaId = savedImage.id;
        }
      }
      if (mediaService.isDataUri(finalFileUrl)) {
        const savedFile = await mediaService.ingestToGridFs(finalFileUrl, {
          req,
          filename: fileName || 'document',
          contentType: fileMimeType || undefined,
        });
        if (savedFile) {
          finalFileUrl = savedFile.url;
          fileMediaId = savedFile.id;
          if (finalFileSize == null) finalFileSize = savedFile.size;
        }
      }
    } catch (err) {
      if (err && err.code === 'MEDIA_TOO_LARGE') {
        return res.status(413).json({
          error: 'That file is too large. Please choose a smaller file.',
        });
      }
      throw err;
    }

    const message = await Message.create({
      chatId,
      senderId,
      senderName: senderName || '',
      text: trimmedText || (messageType === 'voice' ? `🎤 Voice message (${voiceDuration || 2}s)` : ''),
      imageUrl: finalImageUrl,
      fileUrl: finalFileUrl,
      fileName: fileName || null,
      fileSize: finalFileSize,
      fileMimeType: fileMimeType || null,
      imageMediaId,
      fileMediaId,
      messageType,
      voiceDuration: Number(voiceDuration) || 0,
      replyTo: mongoose.Types.ObjectId.isValid(replyTo) ? replyTo : null,
      clientMessageId: cleanClientMsgId,
      statusId: statusContext ? statusContext.status._id : null,
      statusAction: statusContext ? statusContext.action : null,
      statusReaction: statusContext ? statusContext.emoji : '',
      statusComment: statusContext ? statusContext.comment : '',
      statusPreview: statusContext
        ? statusPreviewForMessage(statusContext.status)
        : '',
      statusType: statusContext ? statusContext.status.type : '',
      isRead: false,
      timestamp: new Date(),
      expiresAt,
    });

    // Update conversation metadata.
    // A single atomic updateOne (instead of a read-modify-write save()) keeps
    // the send path fast and safe: both participants may write this chat
    // document concurrently (previews, read receipts, typing flags), and a
    // full-document save of a stale doc would either overwrite the other
    // participant's write or fail with a mongoose VersionError (which the
    // client would then retry — doubling send latency).
    let preview = trimmedText;
    if (messageType === 'voice') {
      preview = '🎤 Voice message';
    } else if (messageType === 'gif') {
      preview = trimmedText ? '🎞 ' + trimmedText : '🎞 GIF';
    } else if (finalImageUrl) {
      preview = trimmedText ? '📷 ' + trimmedText : '📷 Photo';
    } else if (finalFileUrl) {
      const fName = fileName || 'Document';
      preview = trimmedText ? '📎 ' + trimmedText : '📎 ' + fName;
    }

    const chatUpdate = {
      $set: {
        lastMessage: message._id,
        lastMessageAt: message.timestamp,
        lastMessagePreview:
          preview.length > 80 ? preview.substring(0, 80) + '...' : preview,
        lastMessageSender: senderId,
        // Sending a message clears any live typing indicator for this sender
        typingBy: null,
        typingUntil: null,
        // A new message re-opens a conversation the viewer had deleted
        // (delete-for-me hides the chat until the other side writes again).
        deletedFor: [],
      },
    };
    // Atomic unread bump: `unreadCounts` is a Map stored as {"<userId>": n},
    // so the dotted path increments exactly the recipient's counter. In a group
    // every other member gets one unread.
    if (isGroup) {
      const inc = {};
      for (const p of chat.participants) {
        const pid = p.toString();
        if (pid !== senderId.toString()) inc[`unreadCounts.${pid}`] = 1;
      }
      if (Object.keys(inc).length) chatUpdate.$inc = inc;
    } else if (recipientIdStr) {
      chatUpdate.$inc = { [`unreadCounts.${recipientIdStr}`]: 1 };
    }

    // Auto-pin the newest admin message in groups that opt into it.
    if (
      isGroup &&
      chat.groupSettings?.autoPin &&
      groupService.isAdmin(chat, senderId)
    ) {
      chatUpdate.$set.pinnedMessage = message._id;
    }

    // Record the status interaction alongside the chat metadata update. A
    // failure here must never block the actual chat message.
    const interactionTask = statusContext
      ? StatusInteraction.create({
          status: statusContext.status._id,
          user: senderId,
          type: statusContext.action,
          emoji: statusContext.emoji,
          comment: statusContext.comment,
          message: message._id,
          expiresAt:
            statusContext.status.expiresAt ||
            new Date(
              new Date(
                statusContext.status.updatedAt ||
                  statusContext.status.createdAt ||
                  Date.now()
              ).getTime() +
                24 * 60 * 60 * 1000
            ),
        }).catch((err) => {
          console.error('[StatusInteraction.create] Error:', err.message);
          return null;
        })
      : Promise.resolve(null);

    // Only populate replyTo when the message actually replies to something,
    // and run it concurrently with the chat metadata update to cut latency.
    const [populatedMessage] = await Promise.all([
      message.replyTo
        ? message.populate('replyTo', REPLY_POPULATE_FIELDS)
        : Promise.resolve(message),
      PrivateChat.updateOne({ _id: chat._id }, chatUpdate),
      interactionTask,
    ]);

    // Broadcast in real-time via SSE to participants (0ms in-memory push)
    sseService.broadcastNewMessage(populatedMessage, chat.participants);

    // Cross-node fan-out: push instantly to SSE clients connected to OTHER
    // backend deployments (round-robin puts a phone's REST call and the other
    // phone's stream on different nodes ~5/6 of the time). Scheduled in the
    // background so it never delays the sender's 201.
    const fanoutTask = fanoutService.fanoutNewMessage(
      populatedMessage,
      chat.participants
    );
    if (fanoutTask && typeof req.waitUntil === 'function') {
      req.waitUntil(fanoutTask);
    }

    // Send FCM push notifications in the background so they never block the
    // sender's HTTP 201 response. In a group every other member is notified.
    const pushRecipients = isGroup
      ? chat.participants.filter((p) => p.toString() !== senderId.toString())
      : recipientId
        ? [recipientId]
        : [];
    if (pushRecipients.length) {
      const pushTask = (async () => {
        try {
          const recUsers = await User.find({ _id: { $in: pushRecipients } }).select(
            pushPolicy.RECIPIENT_FIELDS
          );
          const pushable = recUsers.filter((u) =>
            pushPolicy.wantsPush(u, chat, senderId)
          );
          // Telegram-style fan-out: every device the recipient is signed in
          // on gets its own push (one FCM token per DeviceSession row).
          const tokensByUser = await pushTargets.tokensByUser(
            pushable.map((u) => u._id),
            pushable
          );
          await Promise.all(
            pushable.map((u) => {
              const tokens = tokensByUser.get(String(u._id)) || [];
              return Promise.all(
                tokens.map((token) =>
                  fcmService
                    .sendStealthNotification(token, {
                      chatId: chat._id,
                      messageId: message._id,
                      senderName: senderName || req.user.username || 'Safe User',
                      toUserId: u._id,
                    })
                    .catch(() => {})
                )
              );
            })
          );
        } catch (err) {
          console.error('[FCM push error]:', err.message);
        }
      })();
      if (typeof req.waitUntil === 'function') {
        req.waitUntil(pushTask);
      }
    }

    // Away auto-reply: if the recipient has it enabled and is offline, send one
    // automatic reply on their behalf. 1-on-1 only — groups never auto-reply.
    if (!isGroup) {
      const autoReplyTask = autoReplyService.maybeAutoReply({
        chat,
        senderId,
        incomingMessage: message,
      });
      if (typeof req.waitUntil === 'function') {
        req.waitUntil(autoReplyTask);
      }
    }

    // Thor Bot AI: when the owner writes in their bot chat and AI chat is on,
    // the assistant answers with an LLM reply (NVIDIA NIM). Bot chats only —
    // this never fires for normal 1-on-1 chats or groups.
    if (!isGroup && chat.isBotChat) {
      const aiReplyTask = aiReplyService.maybeAIReply({
        chat,
        senderId,
        incomingMessage: message,
      });
      if (typeof req.waitUntil === 'function') {
        req.waitUntil(aiReplyTask);
      }
    }

    res.status(201).json({
      success: true,
      message: populatedMessage,
    });
  } catch (error) {
    console.error('[ChatController.sendMessage] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Mark Conversation Messages as Read
 * PATCH /api/chat/messages/read
 */
exports.markAsRead = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { chatId } = req.body;

    if (!chatId) {
      return res.status(400).json({ error: 'chatId is required' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    // Only a participant may mark this conversation as read; otherwise anyone
    // could forge read receipts for another pair's chat.
    if (!chat.participants.some((p) => p.toString() === userId.toString())) {
      return res.status(403).json({ error: 'Not authorized in this conversation' });
    }

    // Mark unread messages received from others as read
    const unreadIds = await Message.find({
      chatId,
      senderId: { $ne: userId },
      isRead: false,
    }).distinct('_id');

    let modifiedCount = 0;
    if (unreadIds.length > 0) {
      const readNow = new Date();
      const result = await Message.updateMany(
        { _id: { $in: unreadIds } },
        { $set: { isRead: true, readAt: readNow, updatedAt: readNow } }
      );
      modifiedCount = result.modifiedCount || 0;

      // Broadcast read receipt to update double checkmarks in UI.
      // messageIds are REQUIRED — clients only flip the ticks for the ids
      // listed here, otherwise the receipt does nothing.
      sseService.broadcastReadReceipt(
        {
          chatId,
          readBy: userId,
          messageIds: unreadIds.map((id) => id.toString()),
          readAt: new Date().toISOString(),
        },
        chat.participants
      );
    }

    // Reset unread count for user only if non-zero
    const currentUnread = chat.unreadCounts?.get(userId.toString()) || 0;
    if (chat.unreadCounts && currentUnread > 0) {
      chat.unreadCounts.set(userId.toString(), 0);
      await chat.save();
    }

    res.status(200).json({
      success: true,
      modifiedCount,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Add Emoji Reaction to Message (Matches Screenshots 12 & 14)
 * POST /api/chat/messages/:messageId/react
 */
exports.addReaction = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { messageId } = req.params;
    const { emoji = '❤️' } = req.body;

    const message = await Message.findById(messageId);
    if (!message) {
      return res.status(404).json({ error: 'Message not found' });
    }

    // Reactions were previously open to any SECRET-mode token: the caller must
    // actually belong to the conversation the message lives in.
    const { chat, error } = await requireParticipant(message.chatId, userId);
    if (error) return res.status(error.status).json({ error: error.message });

    // Check if user already reacted with this emoji
    const existingIndex = message.reactions.findIndex(
      (r) => r.user.toString() === userId.toString() && r.emoji === emoji
    );

    if (existingIndex > -1) {
      message.reactions.splice(existingIndex, 1); // Remove reaction if clicked again
    } else {
      message.reactions.push({ user: userId, emoji });
    }

    await message.save();

    // Broadcast reaction update via SSE
    sseService.broadcastReaction(
      {
        messageId: message._id,
        chatId: message.chatId,
        reactions: message.reactions,
      },
      chat.participants
    );

    res.status(200).json({
      success: true,
      reactions: message.reactions,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Edit a Message (1-minute window)
 * PUT /api/chat/messages/:messageId
 *
 * Rules (Telegram-like):
 *  - only the original sender may edit
 *  - only text-bearing messages are editable (text / gif with a caption)
 *  - editing is allowed for MESSAGE_EDIT_WINDOW_MS after the message was sent
 */
const MESSAGE_EDIT_WINDOW_MS = 60 * 1000;

exports.editMessage = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { messageId } = req.params;
    const { text } = req.body;

    if (!mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({ error: 'Invalid message id' });
    }

    const newText = typeof text === 'string' ? text.trim() : '';
    if (!newText) {
      return res.status(400).json({ error: 'Message text cannot be empty' });
    }

    const message = await Message.findById(messageId);
    if (!message) {
      return res.status(404).json({ error: 'Message not found' });
    }

    if (message.senderId.toString() !== userId.toString()) {
      return res.status(403).json({ error: 'Only the sender can edit a message' });
    }

    if (
      message.messageType === 'voice' ||
      message.messageType === 'file' ||
      message.messageType === 'call'
    ) {
      return res.status(400).json({ error: 'This message type cannot be edited' });
    }

    const age = Date.now() - new Date(message.timestamp).getTime();
    if (age > MESSAGE_EDIT_WINDOW_MS) {
      return res.status(403).json({
        error: 'Edit window expired (messages can only be edited for 1 minute)',
        editWindowMs: MESSAGE_EDIT_WINDOW_MS,
      });
    }

    message.text = newText;
    message.isEdited = true;
    message.editedAt = new Date();
    await message.save();

    // Keep the conversation list preview in sync when the edited message is
    // the chat's newest one, otherwise the list would keep showing old text.
    const chat = await PrivateChat.findById(message.chatId).select(
      '_id participants lastMessage lastMessagePreview'
    );
    if (chat && chat.lastMessage && chat.lastMessage.toString() === message._id.toString()) {
      chat.lastMessagePreview = (message.messageType === 'gif' ? '🎞 ' : '') + newText;
      await chat.save();
    }

    if (chat) {
      sseService.broadcastMessageEdit(
        {
          messageId: message._id,
          chatId: message.chatId,
          text: newText,
          isEdited: true,
          editedAt: message.editedAt.toISOString(),
        },
        chat.participants
      );
    }

    res.status(200).json({
      success: true,
      message,
    });
  } catch (error) {
    console.error('[ChatController.editMessage] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Real GIF Search (proxy over Giphy / Tenor)
 * GET /api/chat/gifs?q=<query>&limit=<n>&offset=<n>
 *
 * `enabled: false` means no API key is configured. `nextOffset` (null when the
 * catalogue is exhausted) lets the app append another page while scrolling.
 * A provider outage answers `enabled: true` with an empty list (and an
 * `error` hint) so the picker degrades quietly.
 */
exports.getGifs = async (req, res) => {
  try {
    const { q = '', limit, offset = 0 } = req.query;
    const result = await gifService.searchGifs(
      q,
      Number(limit) || 24,
      Number(offset) || 0,
    );
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    res.status(200).json({
      success: true,
      enabled: true,
      provider: gifService.providerKind(),
      items: [],
      error: error.message,
    });
  }
};

/**
 * Server-Sent Events (SSE) Stream Endpoint (Serverless & Multi-Instance Aware)
 * GET /api/chat/stream
 */
exports.streamChatSSE = async (req, res) => {
  const userId = req.user.userId;
  const { chatId, since, clientId = '', clientTs = 0 } = req.query;
  const connId = presenceService.generateConnId();

  // Set SSE Headers
  const sseHeaders = {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  };
  const corsOrigin = resolveCorsOrigin(req.headers && req.headers.origin);
  if (corsOrigin) sseHeaders['Access-Control-Allow-Origin'] = corsOrigin;
  res.writeHead(200, sseHeaders);

  // Register client in in-memory SSE service (for same-instance instant delivery)
  const removeClient = sseService.addClient(userId, res, chatId);
  const registerPromise = presenceService
    .markUserOnline(userId, {
      connId,
      clientId: typeof clientId === 'string' ? clientId : '',
      clientTs: Number(clientTs) || 0,
    })
    .catch(() => {});

  // Dedupe guard: messages can reach this client through both the
  // same-instance listener and the DB sync poll — deliver each id once.
  const sentIds = new Set();
  const rememberSent = (id) => {
    sentIds.add(id);
    if (sentIds.size > 500) {
      sentIds.clear();
    }
  };

  // Reaction state per message id (no "reactedAt" timestamp exists in the
  // schema, so — like typing on the Workers path — changes are detected by
  // signature). `lastReactionChat` remembers the chatId of a message whose
  // reactions were all removed, so it drops out of the query result but can
  // still be told apart from "never had reactions".
  const lastReactionSignature = new Map();
  const lastReactionChat = new Map();
  const lastPresenceSignature = new Map();

  // Cross-instance database sync (Crucial for Vercel Serverless):
  // Since serverless functions run across separate isolated instances,
  // we poll MongoDB every second to bridge instances and guarantee delivery.
  // `since` lets a reconnecting client tell us its newest message timestamp,
  // so nothing that arrived while the stream was down gets missed.
  let lastCheckedTime = since ? new Date(since) : new Date();
  let isChecking = false;
  let cleanedUp = false;

  // Snapshot this user's chat ids once — used to push same-instance
  // broadcasts instantly (sender and receiver on the same warm lambda).
  let userChatIds = new Set();
  let contactUserIds = new Set();
  try {
    const userChats = await PrivateChat.find({ participants: userId })
      .select('_id participants')
      .lean();
    userChatIds = new Set(userChats.map((c) => c._id.toString()));
    for (const c of userChats) {
      if (Array.isArray(c.participants)) {
        for (const p of c.participants) {
          const pid = p && p._id ? p._id.toString() : p ? p.toString() : '';
          if (pid && pid !== userId.toString()) {
            contactUserIds.add(pid);
          }
        }
      }
    }
  } catch (err) {
    // Non-fatal: DB sync poll still covers delivery.
  }

  // Instant push for messages broadcast on THIS instance (no 1s wait).
  const onSameInstanceMessage = (msg) => {
    if (!msg || !msg.chatId) return;
    // Our own outgoing messages already appear via HTTP response - except
    // call history entries, which the server writes on the caller's behalf.
    if (
      msg.senderId &&
      msg.senderId.toString() === userId &&
      msg.messageType !== 'call'
    ) {
      return;
    }
    const cid = msg.chatId.toString();
    if (!userChatIds.has(cid)) return;
    const mid = msg._id ? msg._id.toString() : null;
    if (!mid || sentIds.has(mid)) return;
    if (chatId && chatId !== cid) return;
    rememberSent(mid);
    sseService.sendEventToClient(res, 'new_message', msg);
  };
  sseService.on('new_message', onSameInstanceMessage);

  // Same-instance read receipts: flip the sender's blue ticks instantly
  // instead of waiting for the DB sync poll.
  const onSameInstanceReadReceipt = (receipt) => {
    if (!receipt || !receipt.chatId || !receipt.readBy) return;
    if (receipt.readBy.toString() === userId) return; // our own receipt
    const cid = receipt.chatId.toString();
    if (!userChatIds.has(cid)) return;
    if (chatId && chatId !== cid) return;
    const ids = Array.isArray(receipt.messageIds) ? receipt.messageIds : [];
    if (ids.length === 0) return;
    sseService.sendEventToClient(res, 'message_read', {
      chatId: cid,
      messageIds: ids,
      timestamp: receipt.readAt || new Date().toISOString(),
    });
  };
  sseService.on('message_read', onSameInstanceReadReceipt);

  // Same-instance typing indicator: forward to the OTHER participant only.
  const onSameInstanceTyping = (event) => {
    if (!event || !event.chatId || !event.userId) return;
    if (event.userId.toString() === userId) return; // our own typing
    const cid = event.chatId.toString();
    if (!userChatIds.has(cid)) return;
    if (chatId && chatId !== cid) return;
    sseService.sendEventToClient(res, 'typing', {
      chatId: cid,
      userId: event.userId.toString(),
      typing: !!event.typing,
      until: event.until || null,
    });
  };
  sseService.on('typing', onSameInstanceTyping);

  // Same-instance message edits: rewrite the bubble instantly instead of
  // waiting for the DB sync poll.
  const onSameInstanceMessageEdit = (edit) => {
    if (!edit || !edit.chatId || !edit.messageId) return;
    const cid = edit.chatId.toString();
    if (!userChatIds.has(cid)) return;
    if (chatId && chatId !== cid) return;
    sseService.sendEventToClient(res, 'message_edit', {
      messageId: edit.messageId.toString(),
      chatId: cid,
      text: edit.text || '',
      isEdited: true,
      editedAt: edit.editedAt || new Date().toISOString(),
    });
  };
  sseService.on('message_edit', onSameInstanceMessageEdit);

  // Same-instance message deletions: drop the bubble in 0ms on both devices
  // instead of waiting for the next delta sync.
  const onSameInstanceMessageDeleted = (event) => {
    if (!event || !event.chatId || !event.messageId) return;
    const cid = event.chatId.toString();
    if (!userChatIds.has(cid)) return;
    if (chatId && chatId !== cid) return;
    sseService.sendEventToClient(res, 'message_deleted', {
      chatId: cid,
      messageId: event.messageId.toString(),
      deletedAt: event.deletedAt || new Date().toISOString(),
    });
  };
  sseService.on('message_deleted', onSameInstanceMessageDeleted);

  // Same-instance presence updates: push online/offline transitions in 0ms.
  const onSameInstancePresence = (event, participantIds) => {
    if (!event || !event.userId) return;
    const contactId = event.userId.toString();
    if (contactId === userId.toString()) return;
    const isRecipient = Array.isArray(participantIds)
      ? participantIds.some((p) => p && p.toString() === userId.toString())
      : contactUserIds.has(contactId);
    if (!isRecipient) return;
    contactUserIds.add(contactId);
    const lastSeenIso = event.lastSeen
      ? new Date(event.lastSeen).toISOString()
      : '';
    const hidden =
      Array.isArray(event.hiddenFor) &&
      event.hiddenFor.some((x) => x && x.toString() === userId.toString());
    lastPresenceSignature.set(
      contactId,
      hidden
        ? '0:'
        : `${event.isOnline ? 1 : 0}:${lastSeenIso}`
    );
    sseService.sendEventToClient(res, 'presence', {
      userId: contactId,
      isOnline: hidden ? false : !!event.isOnline,
      lastSeen: hidden ? null : event.lastSeen || null,
      onlineUntil: hidden ? null : event.onlineUntil || null,
      onlineTtlMs: hidden ? 0 : event.onlineTtlMs || 0,
      lastSeenHidden: hidden,
      timestamp: event.timestamp || new Date().toISOString(),
    });
  };
  sseService.on('presence', onSameInstancePresence);

  // Voice/video call signalling: instant on this instance, DB poll across
  // instances (the poll runs inside dbSyncInterval below).
  const callPump = callService.createSignalPump(userId, (event, data) =>
    sseService.sendEventToClient(res, event, data)
  );
  const onSameInstanceCallSignal = (sig) => callPump.onSignal(sig);
  sseService.on('call_signal', onSameInstanceCallSignal);

  const presenceRefreshInterval = setInterval(() => {
    if (!cleanedUp) {
      presenceService.refreshSseConnection(userId, connId).catch(() => {});
    }
  }, 20000);

  const dbSyncInterval = setInterval(async () => {
    if (isChecking || cleanedUp) return;
    isChecking = true;

    try {
      await callPump.poll().catch(() => {});
      const now = new Date();

      // 1. Find user's active conversations
      const queryChats = { participants: userId };
      if (chatId && mongoose.Types.ObjectId.isValid(chatId)) {
        queryChats._id = chatId;
      }
      const userChats = await PrivateChat.find(queryChats).select('_id participants').lean();
      const chatIds = userChats.map((c) => c._id);
      const pollContactIds = new Set();
      for (const c of userChats) {
        userChatIds.add(c._id.toString());
        if (Array.isArray(c.participants)) {
          for (const p of c.participants) {
            const pid = p && p._id ? p._id.toString() : p ? p.toString() : '';
            if (pid && pid !== userId.toString()) {
              pollContactIds.add(pid);
              contactUserIds.add(pid);
            }
          }
        }
      }

      if (chatIds.length > 0) {
        // 2. Check for new messages from others since lastCheckedTime
        const newMessages = await Message.find({
          chatId: { $in: chatIds },
          $or: [
            { senderId: { $ne: userId } },
            { senderId: userId, messageType: 'call' },
          ],
          createdAt: { $gt: lastCheckedTime },
        })
          .populate('replyTo', REPLY_POPULATE_FIELDS)
          .sort({ createdAt: 1 });

        for (const msg of newMessages) {
          const mid = msg._id.toString();
          if (sentIds.has(mid)) continue;
          rememberSent(mid);
          sseService.sendEventToClient(res, 'new_message', msg);
        }

        // 3. Check for read status changes on messages sent by this user
        const recentlyReadMessages = await Message.find({
          chatId: { $in: chatIds },
          senderId: userId,
          isRead: true,
          readAt: { $gt: lastCheckedTime },
        }).select('_id chatId readAt');

        if (recentlyReadMessages.length > 0) {
          const chatGroups = {};
          for (const m of recentlyReadMessages) {
            const cid = m.chatId.toString();
            if (!chatGroups[cid]) chatGroups[cid] = [];
            chatGroups[cid].push(m._id);
          }
          for (const [cId, msgIds] of Object.entries(chatGroups)) {
            sseService.sendEventToClient(res, 'message_read', {
              chatId: cId,
              messageIds: msgIds,
              timestamp: now.toISOString(),
            });
          }
        }

        // 4. Emoji reaction changes (same signature/diff approach as the
        //    Workers handler — the in-memory broadcast only reaches clients
        //    on this same instance, so the DB is polled to bridge them).
        if (chatId) {
          const reactedMessages = await Message.find({
            chatId: { $in: chatIds },
            'reactions.0': { $exists: true },
          })
            .sort({ timestamp: -1 })
            .limit(30)
            .select('_id chatId reactions')
            .lean();

          const stillReacted = new Set();
          for (const m of reactedMessages) {
            const mid = m._id.toString();
            stillReacted.add(mid);
            const cid = m.chatId.toString();
            lastReactionChat.set(mid, cid);
            const reactionList = m.reactions || [];
            const signature = reactionList
              .map((r) => `${r.user ? r.user.toString() : ''}:${r.emoji || ''}`)
              .sort()
              .join(',');

            // The first poll of a fresh connection also emits: the client
            // fetched the history just before connecting, and the event is
            // idempotent (it replaces the reaction list), so re-pushing heals
            // anything that changed in between.
            if (lastReactionSignature.get(mid) === signature) continue;
            lastReactionSignature.set(mid, signature);

            sseService.sendEventToClient(res, 'message_reaction', {
              messageId: mid,
              chatId: cid,
              reactions: reactionList,
            });
          }

          // Every reaction removed from a message we were tracking.
          for (const [mid, signature] of lastReactionSignature.entries()) {
            if (stillReacted.has(mid) || signature === '') continue;
            lastReactionSignature.set(mid, '');
            const cid = lastReactionChat.get(mid);
            lastReactionChat.delete(mid);
            if (cid) {
              sseService.sendEventToClient(res, 'message_reaction', {
                messageId: mid,
                chatId: cid,
                reactions: [],
              });
            }
          }

          // 5. Message edits (the 1-minute edit window). Our own edits are
          //    already applied optimistically by the client, so only
          //    messages rewritten by the other participant are forwarded.
          const editedMessages = await Message.find({
            chatId: { $in: chatIds },
            senderId: { $ne: userId },
            isEdited: true,
            editedAt: { $gt: lastCheckedTime },
          }).select('_id chatId text isEdited editedAt');

          for (const m of editedMessages) {
            sseService.sendEventToClient(res, 'message_edit', {
              messageId: m._id.toString(),
              chatId: m.chatId.toString(),
              text: m.text || '',
              isEdited: true,
              editedAt: m.editedAt ? m.editedAt.toISOString() : now.toISOString(),
            });
          }
        }
      }

      // 6. Contact presence changes (cross-instance + lease expiry)
      if (pollContactIds.size > 0 && User && typeof User.find === 'function') {
        const contacts = await User.find({
          _id: { $in: Array.from(pollContactIds) },
        })
          .select('_id isOnline lastActiveDate onlineUntil presenceUpdatedAt privacy')
          .lean();
        const nowMs = now.getTime();
        for (const contact of contacts) {
          const cid = contact._id.toString();
          const presence = presenceService.computeUserPresence(contact, nowMs);
          const lastSeenIso = presence.lastSeen
            ? new Date(presence.lastSeen).toISOString()
            : '';
          const signature = `${presence.isOnline ? 1 : 0}:${lastSeenIso}`;
          if (lastPresenceSignature.get(cid) === signature) continue;
          lastPresenceSignature.set(cid, signature);
          sseService.sendEventToClient(
            res,
            'presence',
            privacyService.redactPresence(
              presenceService.buildPresencePayload(cid, presence, nowMs),
              contact.privacy,
              userId,
              { isContact: true }
            )
          );
        }
      }

      lastCheckedTime = now;
    } catch (err) {
      // Quietly log and continue
    } finally {
      isChecking = false;
    }
  }, 1000);

  // Keep the same-instance listeners scoped to this connection's lifetime.
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(dbSyncInterval);
    clearInterval(presenceRefreshInterval);
    sseService.off('new_message', onSameInstanceMessage);
    sseService.off('message_read', onSameInstanceReadReceipt);
    sseService.off('typing', onSameInstanceTyping);
    sseService.off('message_edit', onSameInstanceMessageEdit);
    sseService.off('message_deleted', onSameInstanceMessageDeleted);
    sseService.off('presence', onSameInstancePresence);
    sseService.off('call_signal', onSameInstanceCallSignal);
    removeClient();
    presenceService
      .handleSseDisconnect(userId, connId, { registerPromise })
      .catch(() => {});
    res.end();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
};

/**
 * Ghost Notification Polling Fallback (PRD Section 2)
 * For Flutter `workmanager` background task
 * GET /api/chat/poll
 */
exports.pollGhostNotifications = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { since } = req.query;

    const sinceDate = since ? new Date(since) : new Date(Date.now() - 3600000);

    const chats = await PrivateChat.find({ participants: userId }).select(
      '_id mutedBy isGroup'
    );
    const me =
      typeof User.findById === 'function'
        ? await User.findById(userId).select('notificationPrefs privacy')
        : null;
    // Muted chats, switched-off chat kinds and blocked senders raise no alert.
    const prefs = me?.notificationPrefs || {};
    const chatIds = chats
      .filter(
        (c) =>
          prefs.enabled !== false &&
          !pushPolicy.isMuted(c, userId) &&
          (c.isGroup ? prefs.groups !== false : prefs.privateChats !== false)
      )
      .map((c) => c._id);

    const unreadMessages = await Message.find({
      chatId: { $in: chatIds },
      senderId: { $nin: [userId, ...(me?.privacy?.blocked || [])] },
      isRead: false,
      timestamp: { $gt: sinceDate },
    })
      .select('_id')
      .sort({ timestamp: -1 })
      .lean();

    const disguisedPrompt = fcmService.getRandomGhostPrompt();

    res.status(200).json({
      success: true,
      serverTime: new Date().toISOString(),
      hasNewMessages: unreadMessages.length > 0,
      unreadCount: unreadMessages.length,
      // Disguised dynamic dummy blog prompt (Stealth engine)
      disguisedNotification: disguisedPrompt,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Clear Chat History (Telegram 3-Dots Menu)
 * DELETE /api/chat/conversations/:chatId/messages
 */
exports.clearChatHistory = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, message: 'Chat history cleared (Mock)' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    if (!chat.participants.some((p) => p.toString() === userId.toString())) {
      return res.status(403).json({ error: 'Not authorized in this conversation' });
    }

    // Delete-for-me (Telegram semantics): the caller's copy is hidden and their
    // device gets a tombstone, but the other participant's history is NOT
    // deleted. A message that arrives afterwards re-opens the thread.
    const clearedAt = new Date();
    chat.clearedFor = setViewerStamp(chat.clearedFor, userId, clearedAt);
    if (chat.unreadCounts) chat.unreadCounts.set(userId.toString(), 0);
    await chat.save();

    res.status(200).json({
      success: true,
      message: 'Chat history cleared for you',
      clearedAt: clearedAt.toISOString(),
      deletedCount: 0,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Delete Entire Conversation (Telegram 3-Dots Menu)
 * DELETE /api/chat/conversations/:chatId
 */
exports.deleteConversation = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, message: 'Conversation deleted (Mock)' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    if (!chat.participants.some((p) => p.toString() === userId.toString())) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    // Delete-for-me: hide the conversation from this viewer's list. The chat
    // (and its messages) are only destroyed once EVERY participant has
    // deleted it, so one person's tap can never wipe the other's history.
    chat.deletedFor = setViewerStamp(chat.deletedFor, userId, new Date());

    const participants = (chat.participants || [])
      .map((p) => p.toString())
      .filter(Boolean);
    const deletedIds = new Set(
      (chat.deletedFor || []).map((e) => refId(e.userId))
    );
    const everyoneDeleted =
      // The assistant chat belongs to one person: deleting it really removes it
      // (the next sync re-provisions a fresh one).
      chat.isBotChat ||
      (participants.length > 0 &&
        participants.every((id) => deletedIds.has(id)));

    // The assistant chat is re-provisioned on the next sync; make sure a
    // cached "already ensured" answer cannot suppress that.
    if (chat.isBotChat) botService.forgetBotEnsured(userId);

    if (!everyoneDeleted) {
      await chat.save();
      return res.status(200).json({
        success: true,
        hidden: true,
        message: 'Conversation deleted for you',
      });
    }

    // Last participant out: now the data can actually go.
    const mediaRows = await Message.find({ chatId })
      .select('imageMediaId fileMediaId')
      .lean();
    await Message.deleteMany({ chatId });
    await mediaService.removeMany(
      mediaRows.flatMap((m) => [m.imageMediaId, m.fileMediaId]).filter(Boolean)
    );
    await PrivateChat.findByIdAndDelete(chatId);

    res.status(200).json({
      success: true,
      hidden: false,
      message: 'Conversation deleted',
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Mute Conversation
 * PATCH /api/chat/conversations/:chatId/mute
 */
exports.toggleMute = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, isMuted: true });
    }

    const { chat, error } = await requireParticipant(chatId, userId);
    if (error) return res.status(error.status).json({ error: error.message });

    const index = chat.mutedBy ? chat.mutedBy.indexOf(userId) : -1;
    let isMuted = false;

    if (!chat.mutedBy) {
      chat.mutedBy = [];
    }

    if (index > -1) {
      chat.mutedBy.splice(index, 1);
    } else {
      chat.mutedBy.push(userId);
      isMuted = true;
    }

    await chat.save();

    res.status(200).json({
      success: true,
      isMuted,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Archive Conversation
 * PATCH /api/chat/conversations/:chatId/archive
 */
exports.toggleArchive = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, isArchived: true });
    }

    const { chat, error } = await requireParticipant(chatId, userId);
    if (error) return res.status(error.status).json({ error: error.message });

    if (!chat.archivedBy) chat.archivedBy = [];
    const index = chat.archivedBy.findIndex((id) => id.toString() === userId.toString());
    let isArchived = false;

    if (index > -1) {
      chat.archivedBy.splice(index, 1);
    } else {
      chat.archivedBy.push(userId);
      isArchived = true;
    }
    await chat.save();
    res.status(200).json({ success: true, isArchived });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Pin Conversation to Top of Chat List
 * PATCH /api/chat/conversations/:chatId/pin
 */
exports.togglePinChat = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, isPinned: true });
    }

    const { chat, error } = await requireParticipant(chatId, userId);
    if (error) return res.status(error.status).json({ error: error.message });

    if (!chat.pinnedBy) chat.pinnedBy = [];
    const index = chat.pinnedBy.findIndex((id) => id.toString() === userId.toString());
    let isPinned = false;

    if (index > -1) {
      chat.pinnedBy.splice(index, 1);
    } else {
      chat.pinnedBy.push(userId);
      isPinned = true;
    }
    await chat.save();
    res.status(200).json({ success: true, isPinned });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Pin Message inside Conversation
 * PATCH /api/chat/conversations/:chatId/pin-message
 */
exports.togglePinMessage = async (req, res) => {
  try {
    const { chatId } = req.params;
    const { messageId } = req.body;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, pinnedMessage: null });
    }

    const { chat, error } = await requireParticipant(chatId, userId);
    if (error) return res.status(error.status).json({ error: error.message });

    // A message can only be pinned inside the conversation it belongs to.
    if (messageId && mongoose.Types.ObjectId.isValid(messageId)) {
      const target = await Message.findById(messageId).select('chatId');
      if (!target || target.chatId.toString() !== chatId.toString()) {
        return res.status(400).json({ error: 'Message is not part of this conversation' });
      }
    }

    if (chat.pinnedMessage && chat.pinnedMessage.toString() === messageId) {
      chat.pinnedMessage = null;
      if (mongoose.Types.ObjectId.isValid(messageId)) {
        await Message.findByIdAndUpdate(messageId, { isPinned: false });
      }
    } else {
      if (chat.pinnedMessage && mongoose.Types.ObjectId.isValid(chat.pinnedMessage)) {
        await Message.findByIdAndUpdate(chat.pinnedMessage, { isPinned: false });
      }
      chat.pinnedMessage = messageId;
      if (mongoose.Types.ObjectId.isValid(messageId)) {
        await Message.findByIdAndUpdate(messageId, { isPinned: true });
      }
    }
    await chat.save();

    let pinnedMsg = null;
    if (chat.pinnedMessage) {
      pinnedMsg = await Message.findById(chat.pinnedMessage).populate('replyTo', REPLY_POPULATE_FIELDS);
    }

    res.status(200).json({ success: true, pinnedMessage: pinnedMsg });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Delete Single Message
 * DELETE /api/chat/messages/:messageId
 */
exports.deleteMessage = async (req, res) => {
  try {
    const { messageId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(200).json({ success: true, messageId });
    }

    const msg = await Message.findById(messageId);
    if (!msg) return res.status(404).json({ error: 'Message not found' });

    const chatId = msg.chatId;

    // Authorization used to be missing here entirely: any SECRET-mode token
    // could delete any message by id. Mirror editMessage — the caller must be
    // in the conversation AND be the original sender.
    const { chat, error } = await requireParticipant(chatId, userId);
    if (error) return res.status(error.status).json({ error: error.message });
    if (msg.senderId.toString() !== userId.toString()) {
      return res.status(403).json({ error: 'Only the sender can delete a message' });
    }

    const mediaIds = [msg.imageMediaId, msg.fileMediaId].filter(Boolean);
    await Message.findByIdAndDelete(messageId);
    // Best-effort: drop the GridFS bytes backing this message's attachment.
    if (mediaIds.length > 0) {
      await mediaService.removeMany(mediaIds);
    }

    // Update conversation if needed
    const lastRemaining = await Message.findOne({ chatId }).sort({ timestamp: -1 });
    let remainingPreview = lastRemaining?.text || '';
    if (!remainingPreview && lastRemaining?.messageType === 'gif') {
      remainingPreview = '🎞 GIF';
    } else if (!remainingPreview && lastRemaining?.imageUrl) {
      remainingPreview = '📷 Photo';
    } else if (!remainingPreview && lastRemaining?.fileUrl) {
      remainingPreview = '📎 ' + (lastRemaining.fileName || 'Document');
    }
    await PrivateChat.findByIdAndUpdate(chatId, {
      lastMessage: lastRemaining?._id || null,
      lastMessagePreview: remainingPreview,
      lastMessageAt: lastRemaining?.timestamp || new Date(),
      $push: {
        deletedMessages: {
          $each: [{ messageId: messageId.toString(), deletedAt: new Date() }],
          $slice: -50,
        },
      },
    });

    // Tell the other devices/participant right away instead of waiting for
    // their next delta sync.
    sseService.broadcastMessageDeleted(
      {
        chatId: chatId.toString(),
        messageId: messageId.toString(),
        deletedBy: userId.toString(),
        deletedAt: new Date().toISOString(),
      },
      chat.participants
    );

    res.status(200).json({ success: true, messageId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Set Self-Destruct Timer for Chat
 * PATCH /api/chat/conversations/:chatId/timer
 */
exports.setSelfDestructTimer = async (req, res) => {
  try {
    const { chatId } = req.params;
    const { seconds = 0 } = req.body;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, selfDestructTimer: Number(seconds) });
    }

    const { chat, error } = await requireParticipant(chatId, userId);
    if (error) return res.status(error.status).json({ error: error.message });

    const next = Number(seconds);
    chat.selfDestructTimer = Number.isFinite(next) && next > 0 ? next : 0;
    await chat.save();

    res.status(200).json({ success: true, selfDestructTimer: chat.selfDestructTimer });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Whether a forwarded message may carry the ORIGINAL author's name/account
 * link into `destChat`. Enforced from that author's "Forwarded messages"
 * audience; if any destination member is not allowed, the attribution is
 * dropped and the app shows a generic "Forwarded message".
 */
async function canShowForwardAttribution(originalSender, destChat, forwarderId) {
  if (!originalSender) return false;
  const ownerId = originalSender._id.toString();
  const others = (destChat.participants || [])
    .map((p) => p.toString())
    .filter((id) => id !== forwarderId.toString() && id !== ownerId);
  if (others.length === 0) return true;
  const contactIds = await privacyService.contactIdsFor(ownerId, others);
  return others.every((id) =>
    privacyService.canView(originalSender.privacy, 'forwardedMessages', id, {
      isContact: contactIds.has(id),
    })
  );
}

/**
 * POST /api/chat/messages/:messageId/forward
 * Body: { chatId, clientMessageId? }
 * Copies a message into another conversation, honouring the original author's
 * "Forwarded messages" audience and the destination's messaging audience.
 */
exports.forwardMessage = async (req, res) => {
  try {
    const senderId = req.user.userId;
    const { messageId } = req.params;
    const { chatId, clientMessageId } = req.body || {};

    if (!chatId || !mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(400).json({ error: 'messageId and chatId are required' });
    }

    const source = await Message.findById(messageId);
    if (!source) return res.status(404).json({ error: 'Message not found' });

    const sourceChat = await PrivateChat.findById(source.chatId);
    if (
      !sourceChat ||
      !sourceChat.participants.some((p) => p.toString() === senderId.toString())
    ) {
      return res.status(403).json({ error: 'Access denied to the source message' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (
      !chat ||
      !chat.participants.some((p) => p.toString() === senderId.toString())
    ) {
      return res.status(403).json({ error: 'Access denied to this conversation' });
    }

    const isGroup = !!chat.isGroup;
    const recipientId = isGroup
      ? null
      : chat.participants.find((p) => p.toString() !== senderId.toString());
    const recipientIdStr = recipientId ? recipientId.toString() : '';

    // Respect the destination's "Who can send me messages" audience first.
    if (!isGroup && recipientId) {
      const recipient = await User.findById(recipientId).select('privacy isBot');
      if (recipient && recipient.isBot !== true) {
        const allowed = privacyService.canMessage(recipient.privacy, senderId, {
          isContact: true,
        });
        if (!allowed) {
          return res.status(403).json({
            success: false,
            code: 'MESSAGES_BLOCKED',
            error: 'This person does not accept messages from you.',
          });
        }
      }
    }

    const originalSender = source.senderId
      ? await User.findById(source.senderId)
          .select('username displayName privacy')
          .lean()
      : null;
    const showAttribution = await canShowForwardAttribution(
      originalSender,
      chat,
      senderId
    );

    const forwarder = await User.findById(senderId)
      .select('displayName username')
      .lean();

    const cleanClientMsgId =
      typeof clientMessageId === 'string' && clientMessageId.trim()
        ? clientMessageId.trim().slice(0, 100)
        : null;

    let messageType =
      source.messageType === 'system' || source.messageType === 'call'
        ? 'text'
        : source.messageType;

    const message = await Message.create({
      chatId,
      senderId,
      senderName: forwarder?.displayName || forwarder?.username || '',
      text: source.text || '',
      imageUrl: source.imageUrl || null,
      fileUrl: source.fileUrl || null,
      videoUrl: source.videoUrl || null,
      thumbnailUrl: source.thumbnailUrl || null,
      fileName: source.fileName || null,
      fileSize: source.fileSize || null,
      fileMimeType: source.fileMimeType || null,
      imageMediaId: source.imageMediaId || null,
      fileMediaId: source.fileMediaId || null,
      videoMediaId: source.videoMediaId || null,
      messageType,
      voiceDuration: source.voiceDuration || 0,
      videoDuration: source.videoDuration || 0,
      forwardedFrom: source.senderId || null,
      forwardedFromName: showAttribution
        ? originalSender?.displayName || originalSender?.username || ''
        : '',
      clientMessageId: cleanClientMsgId,
      isRead: false,
      timestamp: new Date(),
    });

    let preview = message.text || '';
    if (messageType === 'voice') {
      preview = '🎤 Voice message';
    } else if (messageType === 'gif') {
      preview = message.text ? '🎞 ' + message.text : '🎞 GIF';
    } else if (message.imageUrl) {
      preview = message.text ? '📷 ' + message.text : '📷 Photo';
    } else if (message.fileUrl) {
      preview = message.text
        ? '📎 ' + message.text
        : '📎 ' + (message.fileName || 'Document');
    }

    const chatUpdate = {
      $set: {
        lastMessage: message._id,
        lastMessageAt: message.timestamp,
        lastMessagePreview:
          preview.length > 80 ? preview.substring(0, 80) + '...' : preview,
        lastMessageSender: senderId,
        typingBy: null,
        typingUntil: null,
      },
    };
    if (isGroup) {
      const inc = {};
      for (const p of chat.participants) {
        const pid = p.toString();
        if (pid !== senderId.toString()) inc[`unreadCounts.${pid}`] = 1;
      }
      if (Object.keys(inc).length) chatUpdate.$inc = inc;
    } else if (recipientIdStr) {
      chatUpdate.$inc = { [`unreadCounts.${recipientIdStr}`]: 1 };
    }

    await PrivateChat.updateOne({ _id: chat._id }, chatUpdate);
    sseService.broadcastNewMessage(message, chat.participants);
    const fanoutTask = fanoutService.fanoutNewMessage(message, chat.participants);
    if (fanoutTask && typeof req.waitUntil === 'function') req.waitUntil(fanoutTask);

    const saved = await Message.findById(message._id).lean();
    res.status(201).json({ success: true, message: saved });
  } catch (error) {
    console.error('[ChatController.forwardMessage] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** Serialize a call log for one viewer (adds the other person's details). */
function serializeCall(call, viewerId, userMap) {
  const viewer = viewerId.toString();
  const callerId = call.callerId.toString();
  const calleeId = call.calleeId.toString();
  const outgoing = callerId === viewer;
  const otherId = outgoing ? calleeId : callerId;
  const other = userMap && userMap.get(otherId);
  return {
    id: call._id,
    direction: outgoing ? 'outgoing' : 'incoming',
    type: call.type,
    status: call.status,
    callerId,
    calleeId,
    otherUserId: otherId,
    otherName: other ? other.displayName || other.username || 'Safe User' : '',
    otherUsername: other ? other.username || '' : '',
    otherAvatarUrl: other ? other.avatarUrl || '' : '',
    otherProfileColor: other ? other.profileColor || '' : '',
    otherEmojiStatus: other ? other.emojiStatus || '' : '',
    startedAt: call.startedAt,
    endedAt: call.endedAt,
    durationSeconds: call.durationSeconds || 0,
    createdAt: call.createdAt,
  };
}

async function buildUserMap(userIds) {
  const map = new Map();
  const ids = Array.from(new Set(userIds.map((x) => x.toString()).filter(Boolean)));
  if (ids.length === 0) return map;
  const users = await User.find({ _id: { $in: ids } })
    .select('username displayName avatarUrl profileColor emojiStatus')
    .lean();
  for (const u of users) map.set(u._id.toString(), u);
  return map;
}

function formatCallClock(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}:${String(m % 60).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }
  return `${m}:${String(r).padStart(2, '0')}`;
}

/**
 * Write a finished call into the two people's chat as a "call" message
 * (Telegram style: "Outgoing voice call 2:31", "Missed video call", ...).
 * Safe to call more than once for the same call: the unique
 * (chatId, senderId, clientMessageId) index makes the second insert a no-op.
 * Never throws - call history must not break call handling.
 */
async function recordCallInChat(call, req) {
  try {
    const terminal = ['ended', 'missed', 'declined'];
    if (!call || !terminal.includes(call.status)) return null;

    const callerId = call.callerId;
    const calleeId = call.calleeId;
    let chat = await PrivateChat.findOne({
      participants: { $all: [callerId, calleeId], $size: 2 },
      isGroup: { $ne: true },
    }).select('_id participants');
    if (!chat) {
      chat = await PrivateChat.create({
        participants: [callerId, calleeId],
        unreadCounts: new Map(),
      });
    }

    const kind = call.type === 'video' ? 'video call' : 'voice call';
    const duration = call.status === 'ended' ? Math.max(0, call.durationSeconds || 0) : 0;
    let text;
    let preview;
    if (call.status === 'missed') {
      text = `Missed ${kind}`;
    } else if (call.status === 'declined') {
      text = `Declined ${kind}`;
    } else {
      text = duration > 0
        ? `${kind[0].toUpperCase()}${kind.slice(1)} (${formatCallClock(duration)})`
        : `${kind[0].toUpperCase()}${kind.slice(1)}`;
    }
    preview = `${call.type === 'video' ? '📹' : '📞'} ${text}`;

    const isMissed = call.status === 'missed';
    let message;
    try {
      message = await Message.create({
        chatId: chat._id,
        senderId: callerId,
        text,
        messageType: 'call',
        callId: call._id,
        callType: call.type === 'video' ? 'video' : 'voice',
        callStatus: call.status,
        callDuration: duration,
        clientMessageId: `call:${call._id}`,
        // Only a missed call is "unread" for the callee.
        isRead: !isMissed,
        timestamp: call.endedAt || new Date(),
      });
    } catch (err) {
      if (err && (err.code === 11000 || /duplicate key/i.test(err.message || ''))) {
        return null; // already recorded
      }
      throw err;
    }

    const chatUpdate = {
      $set: {
        lastMessage: message._id,
        lastMessageAt: message.timestamp,
        lastMessagePreview: preview,
        lastMessageSender: callerId,
      },
    };
    if (isMissed) {
      chatUpdate.$inc = { [`unreadCounts.${String(calleeId)}`]: 1 };
    }
    await PrivateChat.updateOne({ _id: chat._id }, chatUpdate);

    sseService.broadcastNewMessage(message, chat.participants);
    const fanoutTask = fanoutService.fanoutNewMessage(message, chat.participants);
    if (fanoutTask && req && typeof req.waitUntil === 'function') {
      req.waitUntil(fanoutTask);
    }
    return message;
  } catch (err) {
    console.error('[ChatController.recordCallInChat] Error:', err.message);
    return null;
  }
}

/**
 * Close every still-ringing call matching [filter] as missed and log each one
 * in its chat. Returns the closed calls.
 */
async function closeRingingCalls(filter, req) {
  const ringing = await CallLog.find({ ...filter, status: 'ringing' });
  if (ringing.length === 0) return [];
  const endedAt = new Date();
  await CallLog.updateMany(
    { _id: { $in: ringing.map((c) => c._id) }, status: 'ringing' },
    { $set: { status: 'missed', endedAt } }
  );
  const task = Promise.all(
    ringing.map((c) => {
      c.status = 'missed';
      c.endedAt = endedAt;
      return recordCallInChat(c, req);
    })
  );
  if (req && typeof req.waitUntil === 'function') req.waitUntil(task);
  else await task;
  return ringing;
}

/** Mark calls nobody answered in time as missed (lazy; no cron needed). */
async function expireStaleCalls(userId, req) {
  try {
    const cutoff = new Date(
      Date.now() - callService.RING_TIMEOUT_MS - callService.RING_TIMEOUT_GRACE_MS
    );
    await closeRingingCalls(
      {
        createdAt: { $lt: cutoff },
        $or: [{ callerId: userId }, { calleeId: userId }],
      },
      req
    );
  } catch (_) {}
}

/**
 * Fire a call push (incoming / cancel) at every device of [userId] without
 * blocking the response. Multi-device: all signed-in phones ring, exactly like
 * Telegram, and a cancel (answered/declined/cancelled elsewhere) reaches all
 * of them.
 */
function pushCallNotification(req, userId, params) {
  const task = (async () => {
    try {
      const u = await User.findById(userId).select('fcmToken').lean();
      const tokens = await pushTargets.tokensForUser(userId, u);
      await Promise.all(
        tokens.map((token) =>
          fcmService
            .sendCallNotification(token, {
              ...params,
              toUserId: userId,
            })
            .catch(() => {})
        )
      );
    } catch (err) {
      console.error('[ChatController.callPush] Error:', err.message);
    }
  })();
  if (req && typeof req.waitUntil === 'function') req.waitUntil(task);
  return task;
}

/**
 * POST /api/chat/calls  Body: { calleeId, type }
 * Honours the callee's "Who can call me" audience, records the attempt and
 * rings the callee (SSE signal for live apps + FCM push for backgrounded ones).
 */
exports.createCall = async (req, res) => {
  try {
    const callerId = req.user.userId;
    const { calleeId, type = 'voice' } = req.body || {};
    if (!calleeId || !mongoose.Types.ObjectId.isValid(calleeId)) {
      return res.status(400).json({ error: 'A valid calleeId is required' });
    }
    if (String(calleeId) === String(callerId)) {
      return res.status(400).json({ error: 'You cannot call yourself' });
    }

    const callee = await User.findById(calleeId).select('username isBot privacy');
    if (!callee) return res.status(404).json({ error: 'User not found' });
    if (callee.isBot === true) {
      return res.status(400).json({ error: 'Thor Bot cannot take calls.' });
    }

    // Privacy: "Who can call me" - participants always count as contacts, so
    // only an explicit Nobody (without an always-share exception) blocks.
    const contactIds = await privacyService.contactIdsFor(callerId, [calleeId]);
    const allowed = privacyService.canView(callee.privacy, 'calls', callerId, {
      isContact: contactIds.has(String(calleeId)),
    });
    if (!allowed) {
      return res.status(403).json({
        success: false,
        code: 'CALLS_BLOCKED',
        error: 'This person does not accept calls from you.',
      });
    }

    await expireStaleCalls(callerId, req);

    // A caller can only have one outgoing call ringing at a time.
    await closeRingingCalls({ callerId }, req);

    const callType = type === 'video' ? 'video' : 'voice';
    const call = await CallLog.create({
      callerId,
      calleeId,
      type: callType,
      status: 'ringing',
    });

    const userMap = await buildUserMap([callerId, calleeId]);

    // Ring the callee: persisted invite (delivered by every node's SSE stream
    // + instantly on this node) and an FCM push for backgrounded / killed apps.
    try {
      await callService.pushSignal({
        callId: call._id,
        fromUserId: callerId,
        toUserId: calleeId,
        kind: 'invite',
        payload: serializeCall(call, calleeId, userMap),
      });
    } catch (err) {
      console.error('[ChatController.createCall] invite signal failed:', err.message);
    }
    const caller = userMap.get(String(callerId));
    pushCallNotification(req, calleeId, {
      kind: 'incoming_call',
      callId: call._id,
      callerName: caller ? caller.displayName || caller.username : 'Safe User',
      callType,
    });

    res.status(201).json({
      success: true,
      call: serializeCall(call, callerId, userMap),
      ringTimeoutSeconds: Math.round(callService.RING_TIMEOUT_MS / 1000),
    });
  } catch (error) {
    console.error('[ChatController.createCall] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * PATCH /api/chat/calls/:callId  Body: { status, durationSeconds? }
 *   accepted - callee answers (only while ringing)
 *   declined - callee refuses (only while ringing)
 *   missed   - caller's ring timer ran out (only while ringing)
 *   ended    - either side hangs up; while still ringing it means
 *              "cancelled" (caller) or "declined" (callee)
 * Terminal states are final, so late/duplicate updates are harmless: the
 * response always carries the call's real status and the other party gets a
 * `status` signal only when something actually changed.
 */
exports.updateCallStatus = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { callId } = req.params;
    const { status, durationSeconds } = req.body || {};
    // Which of the account's devices made this change. Its other devices use
    // it to ignore the echoed status update and stop ringing instead.
    const actingDeviceId = String(req.body?.deviceId || '').trim().slice(0, 128);
    if (!mongoose.Types.ObjectId.isValid(callId)) {
      return res.status(400).json({ error: 'A valid callId is required' });
    }
    const call = await CallLog.findById(callId);
    if (!call) return res.status(404).json({ error: 'Call not found' });

    const isCaller = String(call.callerId) === String(userId);
    const isCallee = String(call.calleeId) === String(userId);
    if (!isCaller && !isCallee) {
      return res.status(403).json({ error: 'Access denied to this call' });
    }

    const terminal = ['declined', 'missed', 'ended'];
    const wasRinging = call.status === 'ringing';
    const previous = call.status;
    const requested = ['accepted', 'declined', 'missed', 'ended'].includes(status)
      ? status
      : null;

    if (requested && !terminal.includes(call.status)) {
      if ((requested === 'accepted' || requested === 'declined') && !isCallee) {
        return res.status(403).json({ error: 'Only the receiver can answer a call' });
      }
      if (requested === 'accepted') {
        if (call.status === 'ringing') {
          call.status = 'accepted';
          call.startedAt = new Date();
        }
      } else if (requested === 'declined') {
        if (call.status === 'ringing') {
          call.status = 'declined';
          call.endedAt = new Date();
        }
      } else if (requested === 'missed') {
        if (call.status === 'ringing') {
          call.status = 'missed';
          call.endedAt = new Date();
        }
      } else if (requested === 'ended') {
        if (call.status === 'ringing') {
          // Hang up before it was answered.
          call.status = isCaller ? 'missed' : 'declined';
        } else {
          call.status = 'ended';
        }
        call.endedAt = new Date();
        if (previous === 'accepted' && call.startedAt) {
          const elapsed = Math.floor((Date.now() - new Date(call.startedAt).getTime()) / 1000);
          call.durationSeconds = Math.max(call.durationSeconds || 0, elapsed);
        }
      }
    }
    if (
      durationSeconds !== undefined &&
      Number.isFinite(Number(durationSeconds)) &&
      call.status === 'ended'
    ) {
      call.durationSeconds = Math.max(
        call.durationSeconds || 0,
        Math.floor(Number(durationSeconds))
      );
    }

    const changed = call.status !== previous;
    if (changed || call.isModified()) await call.save();

    // The call just finished: put it in both people's chat history.
    if (changed && terminal.includes(call.status)) {
      const recordTask = recordCallInChat(call, req);
      if (typeof req.waitUntil === 'function') req.waitUntil(recordTask);
      else await recordTask;
    }

    if (changed) {
      const otherId = isCaller ? call.calleeId : call.callerId;
      try {
        await callService.pushSignal({
          callId: call._id,
          fromUserId: userId,
          toUserId: otherId,
          kind: 'status',
          payload: {
            status: call.status,
            durationSeconds: call.durationSeconds || 0,
            byDeviceId: actingDeviceId,
          },
        });
      } catch (err) {
        console.error('[ChatController.updateCallStatus] signal failed:', err.message);
      }
      // Caller gave up while the callee's phone was still ringing: silence it.
      if (wasRinging && isCaller) {
        pushCallNotification(req, otherId, {
          kind: 'call_cancel',
          callId: call._id,
          callType: call.type,
          byDeviceId: actingDeviceId,
        });
      }
      // The receiver picked up / declined on one phone. Its other signed-in
      // phones are still ringing: tell them and clear their call notification.
      if (
        wasRinging &&
        isCallee &&
        ['accepted', 'declined', 'missed'].includes(call.status)
      ) {
        try {
          await callService.pushSignal({
            callId: call._id,
            fromUserId: userId,
            toUserId: userId,
            kind: 'status',
            payload: {
              status: call.status,
              durationSeconds: call.durationSeconds || 0,
              byDeviceId: actingDeviceId,
            },
          });
        } catch (err) {
          console.error(
            '[ChatController.updateCallStatus] self signal failed:',
            err.message
          );
        }
        pushCallNotification(req, userId, {
          kind: 'call_cancel',
          callId: call._id,
          callType: call.type,
          byDeviceId: actingDeviceId,
        });
      }
    }

    const userMap = await buildUserMap([call.callerId, call.calleeId]);
    res.status(200).json({ success: true, call: serializeCall(call, userId, userMap) });
  } catch (error) {
    console.error('[ChatController.updateCallStatus] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/chat/calls/:callId/signal  Body: { kind: offer|answer|ice, payload }
 * Relays WebRTC signalling to the other participant.
 */
exports.postCallSignal = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { callId } = req.params;
    const { kind, payload } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(callId)) {
      return res.status(400).json({ error: 'A valid callId is required' });
    }
    if (!['offer', 'answer', 'ice'].includes(kind)) {
      return res.status(400).json({ error: 'kind must be offer, answer or ice' });
    }
    let size = 0;
    try {
      size = JSON.stringify(payload === undefined ? null : payload).length;
    } catch (_) {
      return res.status(400).json({ error: 'Invalid payload' });
    }
    if (size > 64 * 1024) {
      return res.status(413).json({ error: 'Signal too large' });
    }

    const call = await CallLog.findById(callId).select('callerId calleeId status');
    if (!call) return res.status(404).json({ error: 'Call not found' });
    const isCaller = String(call.callerId) === String(userId);
    const isCallee = String(call.calleeId) === String(userId);
    if (!isCaller && !isCallee) {
      return res.status(403).json({ error: 'Access denied to this call' });
    }
    if (['declined', 'missed', 'ended'].includes(call.status)) {
      return res.status(409).json({ error: 'Call is over', status: call.status });
    }
    if (kind === 'offer' && !isCaller) {
      return res.status(403).json({ error: 'Only the caller sends the offer' });
    }
    if (kind === 'answer' && !isCallee) {
      return res.status(403).json({ error: 'Only the receiver sends the answer' });
    }

    await callService.pushSignal({
      callId: call._id,
      fromUserId: userId,
      toUserId: isCaller ? call.calleeId : call.callerId,
      kind,
      payload: payload === undefined ? null : payload,
    });
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('[ChatController.postCallSignal] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/calls/signals?since=<ISO>
 * Polling fallback for when the SSE stream is down mid-call.
 */
exports.getCallSignals = async (req, res) => {
  try {
    const userId = req.user.userId;
    const sinceRaw = req.query && req.query.since;
    let since = sinceRaw ? new Date(sinceRaw) : new Date(Date.now() - 60 * 1000);
    if (Number.isNaN(since.getTime())) since = new Date(Date.now() - 60 * 1000);
    const signals = await CallSignal.find({
      toUserId: userId,
      createdAt: { $gt: since },
    })
      .sort({ createdAt: 1 })
      .limit(300)
      .lean();
    res.status(200).json({
      success: true,
      serverTime: new Date().toISOString(),
      signals: signals.map((s) => callService.toPlainSignal(s)),
    });
  } catch (error) {
    console.error('[ChatController.getCallSignals] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/calls/pending
 * Calls that are ringing for this user right now (used after the app is
 * opened from the incoming-call notification and unlocked).
 */
exports.getPendingCalls = async (req, res) => {
  try {
    const userId = req.user.userId;
    await expireStaleCalls(userId, req);
    const cutoff = new Date(Date.now() - callService.RING_TIMEOUT_MS - 5000);
    const calls = await CallLog.find({
      calleeId: userId,
      status: 'ringing',
      createdAt: { $gt: cutoff },
    })
      .sort({ createdAt: -1 })
      .limit(3)
      .lean();
    const userMap = await buildUserMap(calls.map((c) => c.callerId));
    res.status(200).json({
      success: true,
      calls: calls.map((c) => serializeCall(c, userId, userMap)),
    });
  } catch (error) {
    console.error('[ChatController.getPendingCalls] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** GET /api/chat/calls/ice - STUN/TURN servers for the call's peer connection. */
exports.getCallIceServers = async (req, res) => {
  try {
    const result = await callService.getIceServers();
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('[ChatController.getCallIceServers] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** GET /api/chat/calls - the caller/callee's recent call history. */
exports.listCalls = async (req, res) => {
  try {
    const userId = req.user.userId;
    await expireStaleCalls(userId, req);
    const calls = await CallLog.find({
      $or: [{ callerId: userId }, { calleeId: userId }],
    })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    const otherIds = calls.map((c) =>
      String(c.callerId) === String(userId) ? c.calleeId : c.callerId
    );
    const userMap = await buildUserMap(otherIds);
    res.status(200).json({
      success: true,
      count: calls.length,
      calls: calls.map((c) => serializeCall(c, userId, userMap)),
    });
  } catch (error) {
    console.error('[ChatController.listCalls] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/chat/gifts  Body: { recipientId, emoji, title }
 * Sends a small profile gift to another account. Honours the recipient's
 * "Who can send me messages" audience (gifts ride the message channel) and
 * records the gift on the receiver so it shows on their profile when the
 * "Gifts" audience allows it.
 */
exports.sendGift = async (req, res) => {
  try {
    const senderId = req.user.userId;
    const { recipientId, emoji = '🎁', title = '' } = req.body || {};
    if (!recipientId || !mongoose.Types.ObjectId.isValid(recipientId)) {
      return res.status(400).json({ error: 'A valid recipientId is required' });
    }
    if (String(recipientId) === String(senderId)) {
      return res.status(400).json({ error: 'You cannot send yourself a gift' });
    }

    const recipient = await User.findById(recipientId).select('username isBot privacy');
    if (!recipient) return res.status(404).json({ error: 'User not found' });

    if (recipient.isBot !== true) {
      const allowed = privacyService.canMessage(recipient.privacy, senderId, {
        isContact: true,
      });
      if (!allowed) {
        return res.status(403).json({
          success: false,
          code: 'MESSAGES_BLOCKED',
          error: 'This person does not accept gifts from you.',
        });
      }
    }

    const sender = await User.findById(senderId)
      .select('username displayName')
      .lean();

    const gift = {
      from: senderId,
      fromName: sender?.displayName || sender?.username || '',
      emoji: emoji.toString().slice(0, 8) || '🎁',
      title: title.toString().trim().slice(0, 120),
      createdAt: new Date(),
    };

    await User.updateOne(
      { _id: recipientId },
      { $push: { gifts: { $each: [gift], $slice: -50 } } }
    );

    res.status(201).json({ success: true, gift });
  } catch (error) {
    console.error('[ChatController.sendGift] Error:', error);
    res.status(500).json({ error: error.message });
  }
};
