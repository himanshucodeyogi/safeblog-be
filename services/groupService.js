/**
 * Group chats.
 *
 * A group is a `PrivateChat` with `isGroup: true`. Reusing the chat document
 * means messages, SSE, fan-out, read receipts, presence and the existing chat
 * list/UI all keep working with no parallel pipeline.
 *
 * Groups are joined ONLY via an invite code — there is no public discovery.
 * `visibility` (public/private) only describes how the invite is shared.
 */
const crypto = require('crypto');
const { PrivateChat, Message, User } = require('../models');
const sseService = require('./sseService');
const fanoutService = require('./fanoutService');

const MAX_MEMBERS = 500;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

const LINK_RE = /(https?:\/\/|www\.|t\.me\/|telegram\.me\/)/i;

/** Generate a short, human-friendly invite code (e.g. GRP7K2M9QX4). */
function generateJoinCode() {
  const bytes = crypto.randomBytes(8);
  let body = '';
  for (let i = 0; i < bytes.length; i += 1) {
    body += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `GRP${body.slice(0, 7)}`;
}

/** Normalise user input (raw code or a full invite link) to a join code. */
function normalizeCode(raw) {
  let value = String(raw || '').trim();
  if (/^https?:\/\//i.test(value) || value.includes('/')) {
    const parts = value.split(/[/?#]+/).filter(Boolean);
    value = parts[parts.length - 1] || value;
  }
  return value.replace(/[^a-z0-9]/gi, '').toUpperCase();
}

function isAdmin(chat, userId) {
  if (!chat || !userId) return false;
  return (chat.groupAdmins || []).some((id) => String(id) === String(userId));
}

/**
 * Validate an outgoing group message against the group's moderation settings.
 * Returns `{ ok: true }` or `{ ok: false, error, code }`.
 */
function moderateOutgoing({ chat, text = '', isAdmin: admin = false }) {
  if (!chat || !chat.isGroup) return { ok: true };
  const settings = chat.groupSettings || {};

  if (settings.onlyAdminsCanPost && !admin) {
    return {
      ok: false,
      code: 'ADMINS_ONLY',
      error: 'Only admins can post in this group',
    };
  }

  const body = String(text || '');
  if (settings.blockLinks && LINK_RE.test(body)) {
    return {
      ok: false,
      code: 'LINKS_BLOCKED',
      error: 'Links are not allowed in this group',
    };
  }

  const words = (settings.wordFilter || [])
    .map((w) => String(w || '').trim().toLowerCase())
    .filter(Boolean);
  if (words.length) {
    const lower = body.toLowerCase();
    for (const word of words) {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
      if (re.test(lower)) {
        return {
          ok: false,
          code: 'WORD_FILTERED',
          error: 'Your message contains a blocked word',
        };
      }
    }
  }

  return { ok: true };
}

/** Persist a system message (join/leave/welcome) and refresh the chat preview. */
async function postSystemMessage(chat, senderId, text) {
  const clean = String(text || '').trim();
  if (!clean) return null;
  try {
    const message = await Message.create({
      chatId: chat._id,
      senderId,
      text: clean.slice(0, 500),
      messageType: 'system',
      isRead: true,
      senderName: 'System',
      timestamp: new Date(),
    });

    await PrivateChat.updateOne(
      { _id: chat._id },
      {
        $set: {
          lastMessage: message._id,
          lastMessageAt: message.timestamp,
          lastMessagePreview: clean.slice(0, 80),
          lastMessageSender: senderId,
          typingBy: null,
          typingUntil: null,
        },
      }
    );

    try {
      sseService.broadcastNewMessage(message, chat.participants);
    } catch (_) {}
    try {
      const fanout = fanoutService.fanoutNewMessage(message, chat.participants);
      if (fanout && typeof fanout.catch === 'function') fanout.catch(() => {});
    } catch (_) {}

    return message;
  } catch (err) {
    console.error('[GroupService] system message error:', err.message);
    return null;
  }
}

function groupDisplayName(chat) {
  return chat.groupName || 'Group';
}

/**
 * Create a group owned by `ownerId` with the given initial member ids.
 * Generates a unique invite code and posts a system message.
 */
async function createGroup({
  ownerId,
  name,
  description = '',
  avatarUrl = '',
  visibility = 'private',
  memberIds = [],
  welcomeMessage = '',
  wordFilter = [],
  blockLinks = false,
  onlyAdminsCanPost = false,
  autoPin = false,
}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Group name is required');

  const uniqueMembers = [
    ...new Set(
      [ownerId, ...memberIds.map(String)].filter((id) =>
        /^[a-f0-9]{24}$/i.test(String(id))
      )
    ),
  ].slice(0, MAX_MEMBERS);

  // The owner must be a real account.
  const owner = await User.findById(ownerId).select('_id displayName username');
  if (!owner) throw new Error('Owner account not found');

  let chat;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      chat = await PrivateChat.create({
        participants: uniqueMembers,
        isGroup: true,
        groupName: cleanName,
        groupDescription: String(description || '').trim().slice(0, 500),
        groupAvatarUrl: String(avatarUrl || '').trim(),
        groupAdmins: [owner._id],
        groupCreatedBy: owner._id,
        groupVisibility: visibility === 'public' ? 'public' : 'private',
        groupJoinCode: generateJoinCode(),
        groupSettings: {
          welcomeMessage: String(welcomeMessage || '').trim().slice(0, 500),
          wordFilter: (Array.isArray(wordFilter) ? wordFilter : [])
            .map((w) => String(w || '').trim())
            .filter(Boolean)
            .slice(0, 100),
          blockLinks: !!blockLinks,
          onlyAdminsCanPost: !!onlyAdminsCanPost,
          autoPin: !!autoPin,
        },
      });
      break;
    } catch (err) {
      // Rare invite-code collision: try a fresh code.
      if (err && err.code === 11000 && attempt < 4) continue;
      throw err;
    }
  }
  if (!chat) throw new Error('Could not create the group');

  const ownerName = owner.displayName || owner.username || 'Someone';
  await postSystemMessage(chat, owner._id, `${ownerName} created "${cleanName}"`);

  return chat;
}

/**
 * Join a group by invite code. Idempotent for existing members.
 * Returns `{ chat, alreadyMember }` or throws with a friendly message.
 */
async function joinGroup({ userId, code }) {
  const normalized = normalizeCode(code);
  if (!normalized) throw new Error('Enter a valid invite code');

  const chat = await PrivateChat.findOne({
    isGroup: true,
    groupJoinCode: normalized,
  });
  if (!chat) throw new Error('Invite code is invalid or has expired');

  const alreadyMember = chat.participants.some(
    (p) => String(p) === String(userId)
  );
  if (alreadyMember) return { chat, alreadyMember: true };

  if (chat.participants.length >= MAX_MEMBERS) {
    throw new Error('This group is full');
  }

  const user = await User.findById(userId).select('_id displayName username');
  if (!user) throw new Error('Account not found');

  chat.participants.push(user._id);
  await chat.save();

  const userName = user.displayName || user.username || 'Someone';
  await postSystemMessage(chat, user._id, `${userName} joined the group`);

  const welcome = (chat.groupSettings && chat.groupSettings.welcomeMessage) || '';
  if (welcome) {
    await postSystemMessage(chat, chat.groupCreatedBy || userId, welcome);
  }

  return { chat, alreadyMember: false };
}

/** Remove a member from a group and post a system message. */
async function removeMember({ chat, actorId, memberId }) {
  if (!isAdmin(chat, actorId)) throw new Error('Only admins can remove members');
  if (String(memberId) === String(chat.groupCreatedBy)) {
    throw new Error('The group owner cannot be removed');
  }
  chat.participants = chat.participants.filter(
    (p) => String(p) !== String(memberId)
  );
  chat.groupAdmins = (chat.groupAdmins || []).filter(
    (a) => String(a) !== String(memberId)
  );
  await chat.save();
  await postSystemMessage(chat, actorId, 'A member was removed');
  return chat;
}

function serializeGroup(chat, { includeCode = false, viewerId = null } = {}) {
  if (!chat) return null;
  const admins = (chat.groupAdmins || []).map((a) => String(a));
  return {
    id: chat._id,
    isGroup: true,
    name: chat.groupName || 'Group',
    description: chat.groupDescription || '',
    avatarUrl: chat.groupAvatarUrl || '',
    visibility: chat.groupVisibility || 'private',
    memberCount: (chat.participants || []).length,
    adminIds: admins,
    createdBy: chat.groupCreatedBy ? String(chat.groupCreatedBy) : null,
    isAdmin: viewerId ? admins.includes(String(viewerId)) : false,
    settings: {
      welcomeMessage: chat.groupSettings?.welcomeMessage || '',
      wordFilter: chat.groupSettings?.wordFilter || [],
      blockLinks: !!chat.groupSettings?.blockLinks,
      onlyAdminsCanPost: !!chat.groupSettings?.onlyAdminsCanPost,
      autoPin: !!chat.groupSettings?.autoPin,
    },
    ...(includeCode ? { joinCode: chat.groupJoinCode || null } : {}),
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
  };
}

module.exports = {
  MAX_MEMBERS,
  generateJoinCode,
  normalizeCode,
  isAdmin,
  moderateOutgoing,
  postSystemMessage,
  createGroup,
  joinGroup,
  removeMember,
  serializeGroup,
  groupDisplayName,
};