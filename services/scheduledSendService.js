/**
 * Scheduled send engine.
 *
 * Delivers one ScheduledJob by inserting a normal Message into the target
 * conversation, updating the chat preview/unread counters, and broadcasting it
 * in real time (SSE + cross-node fan-out + FCM). It is intentionally decoupled
 * from the HTTP `sendMessage` controller so the cron runner can call it with no
 * request context.
 *
 * Media is already on Cloudinary when the job is created, so only URLs are
 * handled here — no base64/GridFS work on the scheduler path.
 */
const mongoose = require('mongoose');
const {
  User,
  PrivateChat,
  Message,
  DecoyBlog,
  Status,
  StatusView,
  StatusInteraction,
} = require('../models');
const sseService = require('./sseService');
const fanoutService = require('./fanoutService');
const fcmService = require('./fcmService');
const mediaService = require('./mediaService');
const groupService = require('./groupService');
const privacyService = require('./privacyService');
const pushPolicy = require('./pushPolicy');
const pushTargets = require('./pushTargets');

// Targets that deliver a chat message.
const SUPPORTED_TARGETS = new Set(['contact', 'bot', 'group']);
// Every target the send engine understands.
const ALL_TARGETS = new Set(['contact', 'bot', 'group', 'blog', 'status']);

const STATUS_TTL_MS = 24 * 60 * 60 * 1000;
const AUTHOR_FIELDS = 'username displayName avatarUrl profileColor emojiStatus';

function httpUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch (_) {
    return null;
  }
}

/** Derive a YouTube poster image so scheduled link statuses render a card. */
function youtubeThumbnail(url) {
  const patterns = [
    /youtube\.com\/watch\?(?:.*&)?v=([\w-]{11})/i,
    /youtu\.be\/([\w-]{11})/i,
    /youtube\.com\/shorts\/([\w-]{11})/i,
    /youtube\.com\/embed\/([\w-]{11})/i,
    /youtube\.com\/live\/([\w-]{11})/i,
  ];
  for (const pattern of patterns) {
    const match = String(url || '').match(pattern);
    if (match) return `https://img.youtube.com/vi/${match[1]}/hqdefault.jpg`;
  }
  return '';
}

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Chat-list preview text for a scheduled payload. */
function previewForPayload(payload = {}) {
  const text = trimmed(payload.text) || trimmed(payload.caption);
  switch (payload.messageType) {
    case 'voice':
      return '🎤 Voice message';
    case 'gif':
      return text ? '🎞 ' + text : '🎞 GIF';
    case 'image':
      return text ? '📷 ' + text : '📷 Photo';
    case 'video':
      return text ? '🎬 ' + text : '🎬 Video';
    case 'file':
      return text ? '📎 ' + text : '📎 ' + (payload.fileName || 'Document');
    default:
      return text;
  }
}

/** Map a scheduled payload onto Message schema fields. */
function messageFieldsFromPayload(payload = {}) {
  const text = trimmed(payload.text) || trimmed(payload.caption);
  const mediaUrl = payload.mediaUrl || null;
  const type = payload.messageType || 'text';

  const fields = {
    text,
    messageType: type,
    imageUrl: null,
    fileUrl: null,
    videoUrl: null,
    thumbnailUrl: payload.thumbnailUrl || null,
    fileName: payload.fileName || null,
    fileSize: payload.fileSize != null ? Number(payload.fileSize) : null,
    fileMimeType: payload.fileMimeType || null,
    voiceDuration: Number(payload.voiceDuration) || 0,
    videoDuration: Number(payload.voiceDuration) || 0,
  };

  if (type === 'image' || type === 'gif') {
    fields.imageUrl = mediaUrl;
  } else if (type === 'file' || type === 'voice') {
    fields.fileUrl = mediaUrl;
  } else if (type === 'video') {
    // The app currently renders videos as file attachments (fileUrl +
    // video/* mime). Mirror that so scheduled videos play in the existing UI,
    // while also keeping the typed videoUrl for future native rendering.
    fields.messageType = 'file';
    fields.fileUrl = mediaUrl;
    fields.fileMimeType = payload.fileMimeType || 'video/mp4';
    fields.videoUrl = mediaUrl;
    fields.videoDuration = Number(payload.voiceDuration) || 0;
  }

  // Voice notes need a human-readable fallback line (same as sendMessage).
  if (type === 'voice' && !fields.text) {
    fields.text = `🎤 Voice message (${fields.voiceDuration || 2}s)`;
  }

  return fields;
}

async function resolveTarget(job) {
  const owner = await User.findById(job.userId);
  if (!owner) throw new Error('Owner account not found');

  if (job.targetType === 'contact') {
    const chat = await PrivateChat.findById(job.targetId);
    if (!chat) throw new Error('Target conversation not found');
    const isOwner = chat.participants.some(
      (p) => String(p) === String(owner._id)
    );
    if (!isOwner) throw new Error('Conversation does not belong to the account');
    // In a 1-on-1 chat the owner must be the sender; the bot is not a member.
    const senderId = owner._id;
    const recipientId = chat.participants.find(
      (p) => String(p) !== String(owner._id)
    );
    // Scheduled and broadcast messages obey blocking and privacy too.
    const recipient = await User.findById(recipientId).select('privacy isBot');
    if (
      recipient &&
      recipient.isBot !== true &&
      !privacyService.canMessage(recipient.privacy, senderId, {
        isContact: true,
        voice: job.payload?.messageType === 'voice',
      })
    ) {
      throw new Error('This person does not accept messages from you');
    }
    return { owner, chat, senderId, recipientId, senderName: owner.displayName || owner.username };
  }

  if (job.targetType === 'bot') {
    const chat = await PrivateChat.findOne({
      isBotChat: true,
      botOwner: owner._id,
    });
    if (!chat) throw new Error('Thor Bot chat not found');
    const botId =
      job.botId ||
      chat.participants.find((p) => String(p) !== String(owner._id));
    const senderId = job.sendAsUser ? owner._id : botId;
    const recipientId = chat.participants.find(
      (p) => String(p) !== String(senderId)
    );
    let senderName = owner.displayName || owner.username;
    if (String(senderId) === String(botId)) {
      const bot = await User.findById(botId).select('displayName username');
      senderName = bot ? bot.displayName || bot.username : 'Thor Bot';
    }
    return { owner, chat, senderId, recipientId, senderName };
  }

  if (job.targetType === 'group') {
    const chat = await PrivateChat.findById(job.targetId);
    if (!chat || !chat.isGroup) throw new Error('Group not found');
    const isMember = chat.participants.some(
      (p) => String(p) === String(owner._id)
    );
    if (!isMember) throw new Error('You are no longer a member of this group');
    // The account posts as itself; a group has no single recipient.
    return {
      owner,
      chat,
      senderId: owner._id,
      recipientId: null,
      senderName: owner.displayName || owner.username,
      isGroup: true,
    };
  }

  throw new Error(`Unsupported target type: ${job.targetType}`);
}

/**
 * Publish one decoy blog story scheduled by the owner. Idempotent per run via
 * `sourceJobKey` so a retried run cannot create a duplicate story.
 */
async function deliverBlogPost(job, { runNonce = null } = {}) {
  // Imported lazily to keep this module free of a hard dependency at load time.
  const blogController = require('../controllers/blogController');

  const owner = await User.findById(job.userId).select(
    '_id username displayName'
  );
  if (!owner) throw new Error('Owner account not found');

  const payload = job.payload || {};
  const title = String(payload.title || '').trim();
  const content = String(payload.content || '').trim();
  if (!title) throw new Error('Blog title is required');
  if (!content) throw new Error('Blog content is required');
  if (content.length > 30000) throw new Error('Blog content is too long');

  const sourceJobKey =
    runNonce != null ? `job:${job._id}:${runNonce}` : null;

  if (sourceJobKey) {
    const existing = await DecoyBlog.findOne({ sourceJobKey });
    if (existing) {
      return { kind: 'blog', blog: existing, preview: title };
    }
  }

  let blog;
  try {
    blog = await DecoyBlog.create({
      userId: owner._id,
      title,
      content,
      mood: payload.mood || 'Reflective',
      isPublic: !!payload.isPublic,
      isDraft: !!payload.isDraft,
      tags: Array.isArray(payload.tags) ? payload.tags : [],
      dailyPrompt: {
        promptText: payload.dailyPromptText || null,
        isPromptResponse: !!payload.dailyPromptText,
      },
      sourceJobKey,
    });
  } catch (err) {
    if (err && err.code === 11000 && sourceJobKey) {
      const existing = await DecoyBlog.findOne({ sourceJobKey });
      if (existing) return { kind: 'blog', blog: existing, preview: title };
    }
    throw err;
  }

  if (!blog.isDraft) {
    try {
      await blogController.bumpStreak(
        owner._id,
        Number(job.tzOffsetMinutes) || 0
      );
    } catch (_) {}
  }
  if (!blog.isDraft && blog.isPublic) {
    try {
      await blogController.notifyFollowersOfNewPost(owner._id, blog._id);
    } catch (_) {}
  }

  return { kind: 'blog', blog, preview: title };
}

/**
 * Publish (or replace) the owner's profile status. Media is expected to be a
 * Cloudinary/HTTP URL, but a data URI is still ingested to GridFS for safety.
 */
async function deliverStatusPost(job, { req = null } = {}) {
  const owner = await User.findById(job.userId).select('_id username displayName');
  if (!owner) throw new Error('Owner account not found');

  const payload = job.payload || {};
  const type = String(payload.postType || 'text').toLowerCase();
  if (!['text', 'image', 'video', 'link'].includes(type)) {
    throw new Error('Status type must be text, image, video or link');
  }

  const text = String(payload.text || payload.caption || '').trim().slice(0, 500);

  const update = {
    user: owner._id,
    type,
    text,
    mediaUrl: '',
    mediaId: null,
    mediaMimeType: '',
    fileName: '',
    fileSize: 0,
    viewCount: 0,
    expiresAt: new Date(Date.now() + STATUS_TTL_MS),
    linkUrl: '',
    linkTitle: '',
    linkThumbnailUrl: '',
  };

  if (type === 'text') {
    if (!text) throw new Error('Status text is required');
  } else if (type === 'image' || type === 'video') {
    const mediaUrl = String(payload.mediaUrl || '').trim();
    if (!mediaUrl) throw new Error('Status media is required');

    const isDataUri = mediaUrl.startsWith(
      type === 'image' ? 'data:image/' : 'data:video/'
    );
    const isHttp = /^https?:\/\//i.test(mediaUrl);
    if (!isDataUri && !isHttp) throw new Error('Invalid status media payload');

    let finalMediaUrl = mediaUrl;
    let mediaId = null;
    let fileSize = Math.max(0, Number(payload.fileSize) || 0);
    if (isDataUri) {
      const saved = await mediaService.ingestToGridFs(mediaUrl, {
        req,
        filename:
          payload.fileName ||
          (type === 'image' ? 'status.jpg' : 'status.mp4'),
        contentType: payload.fileMimeType || undefined,
      });
      if (saved) {
        finalMediaUrl = saved.url;
        mediaId = saved.id;
        if (!fileSize) fileSize = saved.size;
      }
    }

    update.mediaUrl = finalMediaUrl;
    update.mediaId = mediaId;
    update.mediaMimeType =
      payload.fileMimeType || (type === 'image' ? 'image/jpeg' : 'video/mp4');
    update.fileName =
      payload.fileName || (type === 'image' ? 'status.jpg' : 'status.mp4');
    update.fileSize = fileSize;
  } else if (type === 'link') {
    const linkUrl = httpUrl(payload.linkUrl);
    if (!linkUrl) throw new Error('A valid http(s) link is required');
    update.linkUrl = linkUrl;
    update.linkTitle = String(payload.linkTitle || '').slice(0, 200);
    update.linkThumbnailUrl = youtubeThumbnail(linkUrl);
  }

  const existing = await Status.findOne({ user: owner._id })
    .select('_id mediaId')
    .lean();

  const status = await Status.findOneAndUpdate({ user: owner._id }, update, {
    upsert: true,
    new: true,
    setDefaultsOnInsert: true,
    runValidators: true,
  }).populate('user', AUTHOR_FIELDS);

  if (existing && existing._id) {
    await Promise.all([
      StatusView.deleteMany({ status: existing._id }),
      StatusInteraction.deleteMany({ status: existing._id }),
      existing.mediaId && String(existing.mediaId) !== String(update.mediaId)
        ? mediaService.remove(existing.mediaId)
        : Promise.resolve(),
    ]);
  }

  const preview =
    type === 'text'
      ? text
      : type === 'link'
        ? update.linkTitle || update.linkUrl
        : text || (type === 'image' ? '📷 Photo status' : '🎬 Video status');

  return { kind: 'status', status, preview };
}

/**
 * Deliver one job. Throws on failure so the caller can mark it failed/retry.
 * Returns `{ message, chat, senderId, recipientId, preview }` for chat targets,
 * or `{ kind: 'blog' | 'status', ... }` for auto-posts.
 */
async function deliverJob(job, { runNonce = null } = {}) {
  if (!ALL_TARGETS.has(job.targetType)) {
    throw new Error(`Target type "${job.targetType}" is not available yet`);
  }
  if (job.targetType === 'blog') {
    return deliverBlogPost(job, { runNonce });
  }
  if (job.targetType === 'status') {
    return deliverStatusPost(job);
  }

  const { chat, senderId, recipientId, senderName } = await resolveTarget(job);
  const payload = job.payload || {};
  const fields = messageFieldsFromPayload(payload);

  // Groups re-check moderation at delivery time: settings may have changed
  // (or the owner may have been demoted) since the job was scheduled.
  if (chat.isGroup) {
    const mod = groupService.moderateOutgoing({
      chat,
      text: fields.text,
      isAdmin: groupService.isAdmin(chat, senderId),
    });
    if (!mod.ok) throw new Error(mod.error);
  }

  const clientMessageId =
    runNonce != null ? `job:${job._id}:${runNonce}` : undefined;

  // Idempotency: a retried run reuses the same clientMessageId, so the unique
  // index prevents a duplicate message and we return the original.
  let message;
  try {
    message = await Message.create({
      chatId: chat._id,
      senderId,
      senderName: senderName || '',
      ...fields,
      clientMessageId: clientMessageId || null,
      isRead: false,
      timestamp: new Date(),
    });
  } catch (err) {
    if (err && err.code === 11000 && clientMessageId) {
      message = await Message.findOne({
        chatId: chat._id,
        senderId,
        clientMessageId,
      });
    } else {
      throw err;
    }
  }
  if (!message) throw new Error('Scheduled message could not be created');

  const preview = previewForPayload(payload);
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

  // Who else should see this as unread / get a push.
  const others = chat.participants.filter((p) => String(p) !== String(senderId));
  if (chat.isGroup) {
    const inc = {};
    for (const p of others) inc[`unreadCounts.${p}`] = 1;
    if (Object.keys(inc).length) chatUpdate.$inc = inc;
    if (
      chat.groupSettings?.autoPin &&
      groupService.isAdmin(chat, senderId)
    ) {
      chatUpdate.$set.pinnedMessage = message._id;
    }
  } else if (recipientId) {
    chatUpdate.$inc = { [`unreadCounts.${recipientId}`]: 1 };
  }
  await PrivateChat.updateOne({ _id: chat._id }, chatUpdate);

  try {
    sseService.broadcastNewMessage(message, chat.participants);
  } catch (_) {}
  try {
    const fanout = fanoutService.fanoutNewMessage(message, chat.participants);
    if (fanout && typeof fanout.catch === 'function') fanout.catch(() => {});
  } catch (_) {}

  // Push notification (skip bots — nobody is there). In a group every other
  // member is notified.
  if (others.length) {
    try {
      const recipients = await User.find({ _id: { $in: others } }).select(
        pushPolicy.RECIPIENT_FIELDS
      );
      const pushable = recipients.filter(
        (u) => !u.isBot && pushPolicy.wantsPush(u, chat, senderId)
      );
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
                  senderName: senderName || 'Safe User',
                  toUserId: u._id,
                })
                .catch(() => {})
            )
          );
        })
      );
    } catch (err) {
      console.error('[ScheduledSend] FCM error:', err.message);
    }
  }

  return { message, chat, senderId, recipientId, preview };
}

module.exports = {
  deliverJob,
  deliverBlogPost,
  deliverStatusPost,
  previewForPayload,
  messageFieldsFromPayload,
  SUPPORTED_TARGETS,
  ALL_TARGETS,
};