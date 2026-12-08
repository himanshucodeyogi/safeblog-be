/**
 * Away auto-reply settings for the caller's account.
 *
 *   GET   /api/chat/autoreply
 *   PATCH /api/chat/autoreply
 */
const { User } = require('../models');

function serializeSettings(user) {
  return {
    enabled: !!user.autoReplyEnabled,
    message: user.autoReplyMessage || '',
    cooldownMinutes: Number(user.autoReplyCooldownMinutes) || 0,
    lastSentAt: user.autoReplyLastAt || null,
  };
}

/** GET /api/chat/autoreply */
exports.getAutoReply = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select(
      'autoReplyEnabled autoReplyMessage autoReplyCooldownMinutes autoReplyLastAt'
    );
    if (!user) return res.status(404).json({ error: 'Account not found' });
    res.status(200).json({ success: true, settings: serializeSettings(user) });
  } catch (error) {
    console.error('[AutoReplyController.getAutoReply] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** PATCH /api/chat/autoreply */
exports.updateAutoReply = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select(
      'autoReplyEnabled autoReplyMessage autoReplyCooldownMinutes autoReplyLastAt'
    );
    if (!user) return res.status(404).json({ error: 'Account not found' });

    const { enabled, message, cooldownMinutes } = req.body || {};

    if (enabled !== undefined) {
      user.autoReplyEnabled = !!enabled;
    }
    if (message !== undefined) {
      const text = String(message).trim();
      if (text.length > 500) {
        return res
          .status(400)
          .json({ error: 'Auto-reply message cannot exceed 500 characters' });
      }
      user.autoReplyMessage = text;
    }
    if (cooldownMinutes !== undefined) {
      const minutes = Number(cooldownMinutes);
      if (!Number.isFinite(minutes) || minutes < 0) {
        return res
          .status(400)
          .json({ error: 'cooldownMinutes must be a positive number' });
      }
      user.autoReplyCooldownMinutes = Math.min(Math.round(minutes), 10080);
    }

    await user.save();
    res.status(200).json({ success: true, settings: serializeSettings(user) });
  } catch (error) {
    console.error('[AutoReplyController.updateAutoReply] Error:', error);
    res.status(500).json({ error: error.message });
  }
};