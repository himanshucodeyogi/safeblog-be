/**
 * Who should receive a message push.
 *
 * A push is skipped when the recipient muted the chat, blocked the sender, or
 * turned message notifications off for that kind of chat. Missing fields mean
 * "notify", so older accounts behave as before.
 */
const privacyService = require('./privacyService');

const RECIPIENT_FIELDS = 'fcmToken isBot notificationPrefs privacy';

function isMuted(chat, userId) {
  const uid = String(userId);
  return !!(chat && chat.mutedBy && chat.mutedBy.some((m) => String(m) === uid));
}

function wantsPush(recipient, chat, senderId) {
  if (!recipient) return false;
  if (isMuted(chat, recipient._id)) return false;
  if (privacyService.isBlocked(recipient.privacy, senderId)) return false;
  const prefs = recipient.notificationPrefs || {};
  if (prefs.enabled === false) return false;
  return chat && chat.isGroup
    ? prefs.groups !== false
    : prefs.privateChats !== false;
}

module.exports = { RECIPIENT_FIELDS, isMuted, wantsPush };
