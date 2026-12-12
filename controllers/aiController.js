/**
 * Thor Bot AI features (NVIDIA NIM).
 *
 * Thin HTTP layer over `services/nimService.js`: smart replies, chat summary,
 * translation, caption/hashtags and natural-language command parsing. Every
 * endpoint checks that the caller is a member of the chat before reading it.
 */
const mongoose = require('mongoose');
const { PrivateChat, Message } = require('../models');
const nimService = require('../services/nimService');

/** Read a chat's recent text history as model messages, viewer-relative. */
async function historyForChat(chatId, viewerId, limit = 40) {
  const docs = await Message.find({
    chatId,
    expiresAt: null,
  })
    .sort({ timestamp: -1 })
    .limit(Math.min(Math.max(Number(limit) || 40, 1), 80))
    .select('senderId text timestamp')
    .lean();

  return docs
    .reverse()
    .filter((m) => (m.text || '').trim())
    .map((m) => ({
      role: String(m.senderId) === String(viewerId) ? 'user' : 'assistant',
      content: m.text,
    }));
}

/** Load a chat and assert the caller is a member; responds on failure. */
async function loadChatForMember(req, res) {
  const { chatId } = req.body || {};
  const userId = req.user.userId;
  if (!chatId || !mongoose.Types.ObjectId.isValid(chatId)) {
    res.status(400).json({ error: 'A valid chatId is required' });
    return null;
  }
  const chat = await PrivateChat.findById(chatId);
  if (!chat) {
    res.status(404).json({ error: 'Conversation not found' });
    return null;
  }
  if (!chat.participants.some((p) => String(p) === String(userId))) {
    res.status(403).json({ error: 'Access denied to this conversation' });
    return null;
  }
  return { chat, userId };
}

/** GET /api/chat/ai/status */
exports.getStatus = async (req, res) => {
  res.status(200).json({
    success: true,
    enabled: nimService.isConfigured(),
    model: nimService.getModel(),
  });
};

/** POST /api/chat/ai/smart-replies { chatId } */
exports.smartReplies = async (req, res) => {
  try {
    if (!nimService.isConfigured()) {
      return res.status(200).json({ success: true, enabled: false, replies: [] });
    }
    const ctx = await loadChatForMember(req, res);
    if (!ctx) return;
    const history = await historyForChat(ctx.chat._id, ctx.userId, 12);
    if (!history.length) {
      return res.status(200).json({ success: true, replies: [] });
    }
    const replies = await nimService.smartReplies({
      history,
      ownerName: req.user.username || 'You',
    });
    res.status(200).json({ success: true, enabled: true, replies });
  } catch (error) {
    console.error('[AIController.smartReplies] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** POST /api/chat/ai/summarize { chatId, limit? } */
exports.summarize = async (req, res) => {
  try {
    if (!nimService.isConfigured()) {
      return res
        .status(503)
        .json({ error: 'AI features are not configured on this server' });
    }
    const ctx = await loadChatForMember(req, res);
    if (!ctx) return;
    const history = await historyForChat(
      ctx.chat._id,
      ctx.userId,
      req.body.limit || 60
    );
    if (!history.length) {
      return res.status(400).json({ error: 'There is nothing to summarise yet' });
    }
    const summary = await nimService.summarize({
      history,
      ownerName: req.user.username || 'You',
    });
    if (!summary) {
      return res.status(502).json({ error: 'The assistant could not respond' });
    }
    res.status(200).json({ success: true, summary });
  } catch (error) {
    console.error('[AIController.summarize] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** POST /api/chat/ai/translate { text, targetLang? } */
exports.translate = async (req, res) => {
  try {
    if (!nimService.isConfigured()) {
      return res
        .status(503)
        .json({ error: 'AI features are not configured on this server' });
    }
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    if (text.length > 4000) {
      return res.status(400).json({ error: 'text is too long' });
    }
    const targetLang = String(req.body?.targetLang || 'English').trim();
    const translated = await nimService.translate({ text, targetLang });
    if (!translated) {
      return res.status(502).json({ error: 'The assistant could not respond' });
    }
    res.status(200).json({ success: true, text: translated, targetLang });
  } catch (error) {
    console.error('[AIController.translate] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** POST /api/chat/ai/caption { text?, context? } */
exports.caption = async (req, res) => {
  try {
    if (!nimService.isConfigured()) {
      return res
        .status(503)
        .json({ error: 'AI features are not configured on this server' });
    }
    const text = String(req.body?.text || '').trim();
    const context = String(req.body?.context || 'social media post').trim();
    const result = await nimService.caption({ text, context });
    if (!result) {
      return res.status(502).json({ error: 'The assistant could not respond' });
    }
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('[AIController.caption] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** POST /api/chat/ai/command { text } — parse a natural-language request. */
exports.command = async (req, res) => {
  try {
    if (!nimService.isConfigured()) {
      return res
        .status(503)
        .json({ error: 'AI features are not configured on this server' });
    }
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    if (text.length > 1000) {
      return res.status(400).json({ error: 'text is too long' });
    }
    const contacts = Array.isArray(req.body?.contacts)
      ? req.body.contacts.map((c) => String(c)).slice(0, 60)
      : [];
    const parsed = await nimService.parseCommand({
      text,
      contacts,
      tzOffsetMinutes: req.body?.tzOffsetMinutes,
    });
    if (!parsed) {
      return res.status(502).json({ error: 'The assistant could not respond' });
    }
    res.status(200).json({ success: true, command: parsed });
  } catch (error) {
    console.error('[AIController.command] Error:', error);
    res.status(500).json({ error: error.message });
  }
};
