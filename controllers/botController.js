/**
 * Thor Bot — assistant settings API.
 *
 * Every account owns exactly one assistant bot. These endpoints expose its
 * profile and the per-user settings that control how scheduled/auto messages
 * are sent (as the bot, or as the owner).
 */
const botService = require('../services/botService');

function serializeBot(bot, chat) {
  return {
    id: bot._id,
    username: bot.username,
    displayName: bot.botDisplayName || bot.displayName || 'Thor Bot',
    bio: bot.bio || '',
    avatarUrl: bot.avatarUrl || '',
    emojiStatus: bot.emojiStatus || '',
    profileColor: bot.profileColor || '',
    chatId: chat ? chat._id : null,
    enabled: bot.botEnabled !== false,
    sendAsUser: !!bot.botSendAsUser,
    aiEnabled: bot.botAiEnabled !== false,
  };
}

/**
 * GET /api/chat/bot
 * Returns the caller's Thor Bot profile + settings (provisioning it lazily).
 */
exports.getBot = async (req, res) => {
  try {
    const result = await botService.getOrCreateBotForUser(req.user.userId);
    if (!result) {
      return res.status(404).json({ error: 'Thor Bot is not available' });
    }
    res.status(200).json({
      success: true,
      bot: serializeBot(result.bot, result.chat),
    });
  } catch (error) {
    console.error('[BotController.getBot] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * PATCH /api/chat/bot
 * Body (all optional):
 *   { displayName?: string, sendAsUser?: boolean, enabled?: boolean,
 *     aiEnabled?: boolean }
 */
exports.updateBot = async (req, res) => {
  try {
    const result = await botService.getOrCreateBotForUser(req.user.userId);
    if (!result) {
      return res.status(404).json({ error: 'Thor Bot is not available' });
    }

    const { bot, chat } = result;
    const { displayName, sendAsUser, enabled, aiEnabled } = req.body || {};

    if (displayName !== undefined) {
      const name = String(displayName).trim();
      if (name.length > 64) {
        return res.status(400).json({ error: 'Bot name cannot exceed 64 characters' });
      }
      const effective = name || 'Thor Bot';
      bot.botDisplayName = effective;
      // Keep the User display name in sync so chat headers/previews update too.
      bot.displayName = effective;
    }

    if (sendAsUser !== undefined) {
      bot.botSendAsUser = !!sendAsUser;
    }

    if (enabled !== undefined) {
      bot.botEnabled = !!enabled;
    }

    if (aiEnabled !== undefined) {
      bot.botAiEnabled = !!aiEnabled;
    }

    await bot.save();

    res.status(200).json({
      success: true,
      bot: serializeBot(bot, chat),
    });
  } catch (error) {
    console.error('[BotController.updateBot] Error:', error);
    res.status(500).json({ error: error.message });
  }
};