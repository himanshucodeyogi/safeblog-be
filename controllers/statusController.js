const mongoose = require('mongoose');
const {
  Status,
  StatusView,
  StatusInteraction,
  PrivateChat,
} = require('../models');
const mediaService = require('../services/mediaService');

// Public profile fields shown on a status card (same shape as chat contacts).
const AUTHOR_FIELDS = 'username displayName avatarUrl profileColor emojiStatus';

// Media (photo / video) is offloaded to MongoDB GridFS by services/mediaService
// so it no longer counts against the 16 MB per-document BSON limit. The status
// document stores a signed media URL plus the GridFS object id.

const STATUS_TYPES = ['text', 'image', 'video', 'link'];

// A status lives for exactly 24 hours, then disappears for everyone.
const STATUS_TTL_MS = 24 * 60 * 60 * 1000;

function cleanString(value, maxLength) {
  const str = value === undefined || value === null ? '' : String(value).trim();
  return maxLength ? str.slice(0, maxLength) : str;
}

function isValidObjectId(value) {
  return mongoose.Types.ObjectId.isValid(value);
}

function parseHttpUrl(value) {
  const raw = cleanString(value, 2048);
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch (_) {
    return null;
  }
}

/** Derive a YouTube poster image so link statuses render a video card. */
function youtubeThumbnail(url) {
  const patterns = [
    /youtube\.com\/watch\?(?:.*&)?v=([\w-]{11})/i,
    /youtu\.be\/([\w-]{11})/i,
    /youtube\.com\/shorts\/([\w-]{11})/i,
    /youtube\.com\/embed\/([\w-]{11})/i,
    /youtube\.com\/live\/([\w-]{11})/i,
  ];
  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) return `https://img.youtube.com/vi/${match[1]}/hqdefault.jpg`;
  }
  return '';
}

function publicUser(user) {
  if (!user || !user._id) return null;
  return {
    id: user._id,
    username: user.username || '',
    displayName: user.displayName || user.username || 'Safe User',
    avatarUrl: user.avatarUrl || '',
    profileColor: user.profileColor || '',
    emojiStatus: user.emojiStatus || '',
  };
}

function authorFromStatus(status) {
  return publicUser(status.user);
}

/** Snapshot text embedded in a status reaction/comment chat message. */
function statusPreviewText(status) {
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

async function hasPrivateChatWith(userA, userB) {
  if (!userA || !userB) return false;
  if (userA.toString() === userB.toString()) return true;
  const chat = await PrivateChat.findOne({
    participants: { $all: [userA, userB], $size: 2 },
  })
    .select('_id')
    .lean();
  return Boolean(chat);
}

function serializeStatus(status) {
  if (!status) return null;
  const author = authorFromStatus(status);
  return {
    id: status._id,
    userId: author ? author.id : status.user,
    type: status.type,
    text: status.text || '',
    mediaUrl: status.mediaUrl || '',
    mediaMimeType: status.mediaMimeType || '',
    fileName: status.fileName || '',
    fileSize: status.fileSize || 0,
    viewCount: Number(status.viewCount) || 0,
    linkUrl: status.linkUrl || '',
    linkTitle: status.linkTitle || '',
    linkThumbnailUrl: status.linkThumbnailUrl || '',
    createdAt: status.createdAt,
    updatedAt: status.updatedAt,
    expiresAt: statusExpiresAt(status),
    author,
  };
}

/** The status expiry, with a safe fallback for rows created before expiry. */
function statusExpiresAt(status) {
  if (!status) return null;
  if (status.expiresAt) return status.expiresAt;
  const base = status.updatedAt || status.createdAt || new Date();
  return new Date(new Date(base).getTime() + STATUS_TTL_MS);
}

/**
 * Mongo filter that only matches statuses inside their 24-hour window.
 * `expiresAt: null` also matches rows created before the expiry field existed,
 * so those keep working for the remainder of their own 24 hours.
 */
function activeStatusFilter(base = {}) {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - STATUS_TTL_MS);
  return {
    ...base,
    $or: [
      { expiresAt: { $gt: now } },
      { expiresAt: null, updatedAt: { $gt: staleCutoff } },
    ],
  };
}

/**
 * GET /api/chat/status/me
 * The signed-in user's current profile status (or null).
 */
exports.getMyStatus = async (req, res) => {
  try {
    const status = await Status.findOne(
      activeStatusFilter({ user: req.user.userId })
    ).populate(
      'user',
      AUTHOR_FIELDS
    );
    return res.status(200).json({
      success: true,
      status: serializeStatus(status),
    });
  } catch (error) {
    console.error('[StatusController.getMyStatus] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * PUT /api/chat/status/me
 * Create or replace the signed-in user's profile status.
 *
 * Body:
 *   { type: 'text', text }
 *   { type: 'image', mediaUrl, mediaMimeType?, fileName?, fileSize?, text? }
 *   { type: 'video', mediaUrl, mediaMimeType?, fileName?, fileSize?, text? }
 *   { type: 'link', linkUrl, linkTitle?, text? }
 */
exports.upsertMyStatus = async (req, res) => {
  try {
    const userId = req.user.userId;
    const body = req.body || {};
    const type = cleanString(body.type, 20).toLowerCase();

    if (!STATUS_TYPES.includes(type)) {
      return res.status(400).json({
        error: 'Status type must be one of: text, image, video, link',
      });
    }

    const text = cleanString(body.text, 500);
    if (text.length > 500) {
      return res.status(400).json({ error: 'Status text cannot exceed 500 characters' });
    }

    const update = {
      user: userId,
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
      if (!text) {
        return res.status(400).json({ error: 'Write something for your text status' });
      }
    } else if (type === 'image' || type === 'video') {
      const mediaUrl = cleanString(body.mediaUrl);
      if (!mediaUrl) {
        return res.status(400).json({
          error: type === 'image' ? 'Choose a photo for your status' : 'Choose a video for your status',
        });
      }

      const expectedPrefix = type === 'image' ? 'data:image/' : 'data:video/';
      const isDataUri = mediaUrl.startsWith(expectedPrefix);
      const isHttpUrl = /^https?:\/\//i.test(mediaUrl);
      if (!isDataUri && !isHttpUrl) {
        return res.status(400).json({
          error:
            type === 'image'
              ? 'Photo status requires an image payload'
              : 'Video status requires a video payload',
        });
      }

      const mimeMatch = /^data:([^;,]+)[;,]/.exec(mediaUrl);
      const mediaMimeType = cleanString(
        body.mediaMimeType || (mimeMatch && mimeMatch[1]),
        100
      ).toLowerCase();
      if (mediaMimeType && !mediaMimeType.startsWith(`${type}/`)) {
        return res.status(400).json({ error: 'Media type does not match the status type' });
      }

      // Offload the base64 payload to GridFS; keep only a signed media URL in
      // the status document so large files bypass the 16 MB BSON limit.
      let finalMediaUrl = mediaUrl;
      let mediaId = null;
      let fileSize = Math.max(0, Number(body.fileSize) || 0);
      if (isDataUri) {
        try {
          const saved = await mediaService.ingestToGridFs(mediaUrl, {
            req,
            filename:
              cleanString(body.fileName, 200) ||
              (type === 'image' ? 'status.jpg' : 'status.mp4'),
            contentType: mediaMimeType || undefined,
          });
          if (saved) {
            finalMediaUrl = saved.url;
            mediaId = saved.id;
            if (!fileSize) fileSize = saved.size;
          }
        } catch (err) {
          if (err && err.code === 'MEDIA_TOO_LARGE') {
            return res.status(413).json({
              error:
                type === 'image'
                  ? 'Photo is too large (max ~20 MB)'
                  : 'Video is too large (max ~20 MB). Try a shorter clip.',
            });
          }
          throw err;
        }
      }

      update.mediaUrl = finalMediaUrl;
      update.mediaId = mediaId;
      update.mediaMimeType = mediaMimeType || (type === 'image' ? 'image/jpeg' : 'video/mp4');
      update.fileName = cleanString(body.fileName, 200) || (type === 'image' ? 'status.jpg' : 'status.mp4');
      update.fileSize = fileSize;
    } else if (type === 'link') {
      const linkUrl = parseHttpUrl(body.linkUrl);
      if (!linkUrl) {
        return res.status(400).json({ error: 'Enter a valid http(s) video link' });
      }
      update.linkUrl = linkUrl;
      update.linkTitle = cleanString(body.linkTitle, 200);
      update.linkThumbnailUrl = youtubeThumbnail(linkUrl);
    }

    const existing = await Status.findOne({ user: userId })
      .select('_id mediaId')
      .lean();

    const status = await Status.findOneAndUpdate(
      { user: userId },
      update,
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
        runValidators: true,
      }
    ).populate('user', AUTHOR_FIELDS);

    // A replaced status is a brand-new status: clear the old audience so the
    // owner's view count / viewers list cannot leak across statuses, and drop
    // the previous status's GridFS media.
    if (existing?._id) {
      await Promise.all([
        StatusView.deleteMany({ status: existing._id }),
        StatusInteraction.deleteMany({ status: existing._id }),
        existing.mediaId &&
        String(existing.mediaId) !== String(update.mediaId)
          ? mediaService.remove(existing.mediaId)
          : Promise.resolve(),
      ]);
    }

    return res.status(200).json({
      success: true,
      message: 'Status updated',
      status: serializeStatus(status),
    });
  } catch (error) {
    console.error('[StatusController.upsertMyStatus] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * DELETE /api/chat/status/me
 * Remove the signed-in user's profile status.
 */
exports.deleteMyStatus = async (req, res) => {
  try {
    const status = await Status.findOne({ user: req.user.userId })
      .select('_id mediaId')
      .lean();
    await Status.deleteOne({ user: req.user.userId });
    if (status?._id) {
      await Promise.all([
        StatusView.deleteMany({ status: status._id }),
        StatusInteraction.deleteMany({ status: status._id }),
        status.mediaId
          ? mediaService.remove(status.mediaId)
          : Promise.resolve(),
      ]);
    }
    return res.status(200).json({ success: true, message: 'Status removed' });
  } catch (error) {
    console.error('[StatusController.deleteMyStatus] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/status/feed
 * Active statuses of everyone the signed-in user has a private chat with.
 */
exports.getStatusFeed = async (req, res) => {
  try {
    const userId = req.user.userId;
    const chats = await PrivateChat.find({ participants: userId })
      .select('participants')
      .lean();

    const contactIds = new Set();
    for (const chat of chats) {
      for (const participant of chat.participants || []) {
        const id = participant.toString();
        if (id !== userId.toString()) contactIds.add(id);
      }
    }

    if (contactIds.size === 0) {
      return res.status(200).json({ success: true, count: 0, statuses: [] });
    }

    const statuses = await Status.find(
      activeStatusFilter({ user: { $in: [...contactIds] } })
    )
      .populate('user', AUTHOR_FIELDS)
      .sort({ updatedAt: -1 })
      .limit(100);

    return res.status(200).json({
      success: true,
      count: statuses.length,
      statuses: statuses.map(serializeStatus),
    });
  } catch (error) {
    console.error('[StatusController.getStatusFeed] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/status/user/:userId
 * Another user's current profile status (shown on their profile screen).
 */
exports.getUserStatus = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidObjectId(userId)) {
      return res.status(400).json({ error: 'Invalid user id' });
    }

    const status = await Status.findOne(
      activeStatusFilter({ user: userId })
    ).populate(
      'user',
      AUTHOR_FIELDS
    );
    return res.status(200).json({
      success: true,
      status: serializeStatus(status),
    });
  } catch (error) {
    console.error('[StatusController.getUserStatus] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/status/id/:statusId
 * A status by its id. Used by status reaction/comment chat bubbles so the
 * exact status can be reopened even after the owner posts a newer one.
 */
exports.getStatusById = async (req, res) => {
  try {
    const { statusId } = req.params;
    if (!isValidObjectId(statusId)) {
      return res.status(400).json({ error: 'Invalid status id' });
    }

    const status = await Status.findOne(
      activeStatusFilter({ _id: statusId })
    ).populate(
      'user',
      AUTHOR_FIELDS
    );
    if (!status) {
      return res.status(404).json({ error: 'Status no longer available' });
    }

    const ownerId = status.user?._id || status.user;
    const allowed = await hasPrivateChatWith(ownerId, req.user.userId);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied to this status' });
    }

    return res.status(200).json({
      success: true,
      status: serializeStatus(status),
    });
  } catch (error) {
    console.error('[StatusController.getStatusById] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/chat/status/:statusId/view
 * Record that the signed-in user opened a status. Repeated opens are
 * idempotent; the owner's viewCount is incremented only on the first view.
 */
exports.recordStatusView = async (req, res) => {
  try {
    const { statusId } = req.params;
    if (!isValidObjectId(statusId)) {
      return res.status(400).json({ error: 'Invalid status id' });
    }

    const status = await Status.findOne(
      activeStatusFilter({ _id: statusId })
    ).select('user viewCount expiresAt updatedAt createdAt');
    if (!status) {
      return res.status(404).json({ error: 'Status no longer available' });
    }

    const viewerId = req.user.userId;
    if (status.user.toString() === viewerId.toString()) {
      return res.status(200).json({
        success: true,
        viewCount: Number(status.viewCount) || 0,
      });
    }

    const allowed = await hasPrivateChatWith(status.user, viewerId);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied to this status' });
    }

    const result = await StatusView.updateOne(
      { status: status._id, viewer: viewerId },
      {
        $setOnInsert: {
          viewedAt: new Date(),
          expiresAt: statusExpiresAt(status),
        },
      },
      { upsert: true }
    );

    let viewCount = Number(status.viewCount) || 0;
    if (result.upsertedCount > 0) {
      const updated = await Status.findByIdAndUpdate(
        status._id,
        { $inc: { viewCount: 1 } },
        { new: true }
      )
        .select('viewCount')
        .lean();
      viewCount = Number(updated?.viewCount) || viewCount + 1;
    }

    return res.status(200).json({ success: true, viewCount });
  } catch (error) {
    console.error('[StatusController.recordStatusView] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/status/:statusId/viewers
 * Owner-only audience list: viewers plus everyone who reacted/commented.
 */
exports.getStatusViewers = async (req, res) => {
  try {
    const { statusId } = req.params;
    if (!isValidObjectId(statusId)) {
      return res.status(400).json({ error: 'Invalid status id' });
    }

    const status = await Status.findOne(
      activeStatusFilter({ _id: statusId })
    ).select('user viewCount expiresAt updatedAt createdAt');
    if (!status) {
      return res.status(404).json({ error: 'Status no longer available' });
    }
    if (status.user.toString() !== req.user.userId.toString()) {
      return res.status(403).json({ error: 'Only the owner can see viewers' });
    }

    const [viewerDocs, interactionDocs] = await Promise.all([
      StatusView.find({ status: status._id })
        .populate('viewer', AUTHOR_FIELDS)
        .sort({ viewedAt: -1 })
        .limit(300)
        .lean(),
      StatusInteraction.find({ status: status._id })
        .populate('user', AUTHOR_FIELDS)
        .sort({ createdAt: -1 })
        .limit(300)
        .lean(),
    ]);

    return res.status(200).json({
      success: true,
      viewCount: Number(status.viewCount) || 0,
      viewers: viewerDocs
        .map((row) => ({
          id: row._id,
          user: publicUser(row.viewer),
          viewedAt: row.viewedAt,
        }))
        .filter((row) => row.user),
      interactions: interactionDocs
        .map((row) => ({
          id: row._id,
          type: row.type,
          emoji: row.emoji || '',
          comment: row.comment || '',
          messageId: row.message,
          user: publicUser(row.user),
          createdAt: row.createdAt,
        }))
        .filter((row) => row.user),
    });
  } catch (error) {
    console.error('[StatusController.getStatusViewers] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};
