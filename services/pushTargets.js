/**
 * Per-device push targets.
 *
 * An account can be signed in on several phones (Telegram-style). Each device
 * registers its own FCM token on its DeviceSession row, so a message or call
 * must be pushed to ALL of them — `User.fcmToken` alone (the old single-token
 * field, kept as a fallback for older app builds) only reaches the last device
 * that signed in.
 *
 * One physical install has one FCM token. The token is therefore bound to the
 * account that is signed in on that device right now (see
 * authController.updateFcmToken, which detaches it from every previous
 * account), and a device that switches accounts stops receiving the old
 * account's pushes.
 */
const { DeviceSession } = require('../models');

function normalizeIds(userIds) {
  const out = [];
  const seen = new Set();
  for (const raw of userIds || []) {
    if (!raw) continue;
    const id = String(raw);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Map userId -> array of unique FCM tokens.
 *
 * [fallbackDocs] are User documents the caller already loaded (they may carry
 * the legacy `fcmToken`). They are used as a fallback so older clients that
 * only registered the single token keep receiving pushes, and so unit tests
 * with a stubbed `User` model still work.
 */
async function tokensByUser(userIds, fallbackDocs = []) {
  const ids = normalizeIds(userIds);
  const map = new Map(ids.map((id) => [id, []]));

  const add = (userId, token) => {
    if (!userId || !token) return;
    const key = String(userId);
    const list = map.get(key) || [];
    if (!list.includes(token)) list.push(token);
    map.set(key, list);
  };

  if (DeviceSession && typeof DeviceSession.find === 'function' && ids.length) {
    try {
      const rows = await DeviceSession.find({
        userId: { $in: ids },
        fcmToken: { $nin: [null, ''] },
        revokedAt: null,
      })
        .select('userId fcmToken')
        .lean();
      for (const row of rows || []) add(row.userId, row.fcmToken);
    } catch (_) {
      // Fall through to the legacy per-user token.
    }
  }

  for (const doc of fallbackDocs || []) {
    if (doc && doc.fcmToken) add(doc._id, doc.fcmToken);
  }

  return map;
}

/** Tokens for one account (a convenience wrapper around tokensByUser). */
async function tokensForUser(userId, fallbackDoc = null) {
  if (!userId) return [];
  const map = await tokensByUser(
    [userId],
    fallbackDoc ? [fallbackDoc] : []
  );
  return map.get(String(userId)) || [];
}

module.exports = { tokensByUser, tokensForUser };