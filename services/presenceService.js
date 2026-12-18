const { PrivateChat, User } = require('../models');
const sseService = require('./sseService');
const privacyService = require('./privacyService');

// Lease duration for an active session (client heartbeats every 15s, SSE pings
// refresh every 20s). Explicit offline / SSE disconnect flips status immediately
// without waiting for this lease to expire.
const PRESENCE_ONLINE_WINDOW_MS = 45 * 1000;
const SSE_CONNECTION_STALE_MS = 60 * 1000;
const SSE_DISCONNECT_GRACE_MS = 1500;

function generateConnId() {
  return `sse_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function computeUserPresence(user, nowMs = Date.now()) {
  if (!user) {
    return { isOnline: false, lastSeen: null, onlineUntil: null, onlineTtlMs: 0 };
  }

  const lastSeen = user.lastActiveDate || null;
  const onlineUntilMs = user.onlineUntil ? new Date(user.onlineUntil).getTime() : 0;
  const lastActiveMs = lastSeen ? new Date(lastSeen).getTime() : 0;
  const presenceUpdatedMs = user.presenceUpdatedAt
    ? new Date(user.presenceUpdatedAt).getTime()
    : 0;

  let isOnline = false;
  if (user.isOnline === true) {
    if (onlineUntilMs > 0) {
      isOnline = onlineUntilMs > nowMs;
    } else if (lastActiveMs > 0) {
      isOnline = nowMs - lastActiveMs < PRESENCE_ONLINE_WINDOW_MS;
    } else {
      isOnline = true;
    }
  } else if (user.isOnline === false && presenceUpdatedMs > 0) {
    isOnline = false;
  } else if (lastActiveMs > 0) {
    // Legacy fallback for records/tests that only populate lastActiveDate
    isOnline = nowMs - lastActiveMs < PRESENCE_ONLINE_WINDOW_MS;
  }

  const effectiveOnlineUntil =
    isOnline && onlineUntilMs > nowMs ? new Date(onlineUntilMs) : null;
  const onlineTtlMs = effectiveOnlineUntil
    ? Math.max(0, effectiveOnlineUntil.getTime() - nowMs)
    : 0;

  return {
    isOnline,
    lastSeen,
    onlineUntil: effectiveOnlineUntil,
    onlineTtlMs,
  };
}

function buildPresencePayload(userId, presence, nowMs = Date.now()) {
  const onlineUntil = presence?.onlineUntil ? new Date(presence.onlineUntil) : null;
  const onlineTtlMs =
    presence?.isOnline && onlineUntil
      ? Math.max(0, onlineUntil.getTime() - nowMs)
      : 0;

  return {
    userId: userId.toString(),
    isOnline: !!presence?.isOnline,
    lastSeen: presence?.lastSeen ? new Date(presence.lastSeen).toISOString() : null,
    onlineUntil: onlineUntil ? onlineUntil.toISOString() : null,
    onlineTtlMs,
    lastSeenHidden: false,
    timestamp: new Date(nowMs).toISOString(),
  };
}

async function runQuery(query) {
  if (!query) return null;
  if (typeof query.lean === 'function') return query.lean();
  return query;
}

async function getContactParticipantIds(userId) {
  if (!PrivateChat || typeof PrivateChat.find !== 'function') return [];
  try {
    const q = PrivateChat.find({ participants: userId });
    const selected = typeof q.select === 'function' ? q.select('participants') : q;
    const chats = await runQuery(selected);
    if (!Array.isArray(chats)) return [];
    const uidStr = userId.toString();
    const ids = new Set();
    for (const c of chats) {
      if (!c || !Array.isArray(c.participants)) continue;
      for (const p of c.participants) {
        const pid = p && p._id ? p._id.toString() : p ? p.toString() : '';
        if (pid && pid !== uidStr) ids.add(pid);
      }
    }
    return Array.from(ids);
  } catch (_) {
    return [];
  }
}

/**
 * Contacts who may NOT see `userId`'s last-seen time, so the real-time
 * presence broadcast can hide it from exactly those people.
 */
function hiddenPresenceRecipients(privacy, contactIds) {
  if (!Array.isArray(contactIds) || contactIds.length === 0) return [];
  return contactIds.filter(
    (cid) => !privacyService.canView(privacy, 'lastSeen', cid, { isContact: true })
  );
}

/**
 * Push the current presence snapshot to all contacts after the owner changes
 * a privacy audience (e.g. Last seen & online -> Nobody). Recipients whose
 * access was revoked get an offline/null payload with `lastSeenHidden`, and
 * recipients whose access was restored get the real presence again.
 */
async function broadcastPresencePrivacyUpdate(userId) {
  if (!User || typeof User.findById !== 'function') return;
  let user = null;
  try {
    const q = User.findById(userId);
    const selected =
      typeof q.select === 'function'
        ? q.select(
            'isOnline lastActiveDate onlineUntil presenceUpdatedAt ghostMode privacy'
          )
        : q;
    user = await runQuery(selected);
  } catch (_) {
    user = null;
  }
  if (!user) return;

  const contactIds = await getContactParticipantIds(userId);
  if (contactIds.length === 0) return;

  const nowMs = Date.now();
  const presence = computeUserPresence(user, nowMs);
  if (user.ghostMode === true) {
    presence.isOnline = false;
    presence.onlineUntil = null;
  }
  const payload = buildPresencePayload(userId, presence, nowMs);
  payload.hiddenFor = hiddenPresenceRecipients(user.privacy, contactIds);
  sseService.broadcastPresence(payload, contactIds);
}

async function clearUserTypingIndicators(userId) {
  if (!PrivateChat || typeof PrivateChat.find !== 'function') return;
  try {
    const now = new Date();
    const q = PrivateChat.find({
      typingBy: userId,
      typingUntil: { $gt: now },
    });
    const chats =
      typeof q.select === 'function'
        ? await q.select('_id participants typingBy typingUntil')
        : await q;
    if (!Array.isArray(chats) || chats.length === 0) return;

    for (const chat of chats) {
      chat.typingBy = null;
      chat.typingUntil = null;
      if (typeof chat.save === 'function') {
        await chat.save().catch(() => {});
      }
      sseService.broadcastTyping(
        {
          chatId: chat._id,
          userId: userId.toString(),
          typing: false,
          until: null,
        },
        chat.participants || []
      );
    }
  } catch (_) {}
}

async function markUserOnline(
  userId,
  { connId = null, clientId = '', clientTs = 0 } = {}
) {
  if (!User || typeof User.findById !== 'function') return null;

  const nowMs = Date.now();
  const now = new Date(nowMs);
  const onlineUntil = new Date(nowMs + PRESENCE_ONLINE_WINDOW_MS);
  const staleCutoff = new Date(nowMs - SSE_CONNECTION_STALE_MS);

  let existing = null;
  try {
    const q = User.findById(userId);
    const selected =
      typeof q.select === 'function'
        ? q.select(
            'isOnline lastActiveDate onlineUntil presenceUpdatedAt lastPresenceClientId lastPresenceClientTs activeSseConnections ghostMode privacy'
          )
        : q;
    existing = await runQuery(selected);
  } catch (_) {
    existing = null;
  }

  if (
    existing &&
    clientId &&
    clientTs > 0 &&
    existing.lastPresenceClientId === clientId &&
    clientTs < (existing.lastPresenceClientTs || 0)
  ) {
    return {
      ignored: true,
      isOnline: computeUserPresence(existing, nowMs).isOnline,
      onlineUntil: existing.onlineUntil || null,
    };
  }

  const wasOnline = existing ? computeUserPresence(existing, nowMs).isOnline : false;
  const ghost = !!(existing && existing.ghostMode === true);

  const setFields = {
    isOnline: !ghost,
    lastActiveDate: now,
    presenceUpdatedAt: now,
    onlineUntil: ghost ? null : onlineUntil,
  };
  if (clientId && clientTs > 0) {
    setFields.lastPresenceClientId = clientId;
    setFields.lastPresenceClientTs = clientTs;
  }

  if (typeof User.updateOne === 'function') {
    if (connId) {
      await User.updateOne(
        { _id: userId },
        {
          $pull: {
            activeSseConnections: {
              $or: [{ connId }, { lastPingAt: { $lt: staleCutoff } }],
            },
          },
        }
      ).catch(() => {});

      await User.updateOne(
        { _id: userId },
        {
          $set: setFields,
          $push: {
            activeSseConnections: {
              $each: [
                {
                  connId,
                  clientId: clientId || '',
                  connectedAt: now,
                  lastPingAt: now,
                },
              ],
              $slice: -20,
            },
          },
        }
      );
    } else {
      await User.updateOne({ _id: userId }, { $set: setFields });
    }
  }

  if (!wasOnline && !ghost) {
    const contactIds = await getContactParticipantIds(userId);
    if (contactIds.length > 0) {
      const payload = buildPresencePayload(
        userId,
        { isOnline: true, lastSeen: now, onlineUntil },
        nowMs
      );
      payload.hiddenFor = hiddenPresenceRecipients(
        existing && existing.privacy,
        contactIds
      );
      sseService.broadcastPresence(payload, contactIds);
    }
  }

  return {
    ignored: false,
    isOnline: !ghost,
    lastSeen: now,
    onlineUntil: ghost ? null : onlineUntil,
  };
}

async function refreshSseConnection(userId, connId) {
  if (!User || typeof User.updateOne !== 'function' || !connId) return;
  const nowMs = Date.now();
  const now = new Date(nowMs);
  const onlineUntil = new Date(nowMs + PRESENCE_ONLINE_WINDOW_MS);

  await User.updateOne(
    {
      _id: userId,
      'activeSseConnections.connId': connId,
      // Ghost mode: keep the connection alive but never advertise presence.
      ghostMode: { $ne: true },
    },
    {
      $set: {
        isOnline: true,
        lastActiveDate: now,
        presenceUpdatedAt: now,
        onlineUntil,
        'activeSseConnections.$.lastPingAt': now,
      },
    }
  ).catch(() => {});
}

async function markUserOffline(
  userId,
  { clientId = '', clientTs = 0 } = {}
) {
  if (!User || typeof User.findById !== 'function') return null;

  const nowMs = Date.now();
  const now = new Date(nowMs);
  const staleCutoff = new Date(nowMs - SSE_CONNECTION_STALE_MS);

  let existing = null;
  try {
    const q = User.findById(userId);
    const selected =
      typeof q.select === 'function'
        ? q.select(
            'isOnline lastActiveDate onlineUntil presenceUpdatedAt lastPresenceClientId lastPresenceClientTs activeSseConnections privacy'
          )
        : q;
    existing = await runQuery(selected);
  } catch (_) {
    existing = null;
  }

  if (!existing) {
    return { ignored: false, isOnline: false };
  }

  if (
    clientId &&
    clientTs > 0 &&
    existing.lastPresenceClientId === clientId &&
    clientTs < (existing.lastPresenceClientTs || 0)
  ) {
    return {
      ignored: true,
      isOnline: computeUserPresence(existing, nowMs).isOnline,
    };
  }

  // If another device (different clientId) still has a live SSE stream, keep
  // the user online and only drop this device's SSE connections.
  const activeConns = Array.isArray(existing.activeSseConnections)
    ? existing.activeSseConnections.filter(
        (c) => c && c.lastPingAt && new Date(c.lastPingAt) >= staleCutoff
      )
    : [];
  const otherDeviceConns = clientId
    ? activeConns.filter((c) => c.clientId && c.clientId !== clientId)
    : [];

  if (otherDeviceConns.length > 0) {
    if (typeof User.updateOne === 'function') {
      await User.updateOne(
        { _id: userId },
        { $pull: { activeSseConnections: { clientId } } }
      ).catch(() => {});
    }
    return { ignored: false, isOnline: true };
  }

  const wasOnline = computeUserPresence(existing, nowMs).isOnline || existing.isOnline === true;

  const setFields = {
    isOnline: false,
    lastActiveDate: now,
    presenceUpdatedAt: now,
    onlineUntil: null,
    activeSseConnections: [],
  };
  if (clientId && clientTs > 0) {
    setFields.lastPresenceClientId = clientId;
    setFields.lastPresenceClientTs = clientTs;
  }

  if (typeof User.updateOne === 'function') {
    const filter =
      clientId && clientTs > 0
        ? {
            _id: userId,
            $or: [
              { lastPresenceClientId: { $ne: clientId } },
              { lastPresenceClientTs: { $lte: clientTs } },
              { lastPresenceClientTs: { $exists: false } },
            ],
          }
        : { _id: userId };

    const res = await User.updateOne(filter, { $set: setFields });
    if (res && res.matchedCount === 0) {
      return { ignored: true, isOnline: true };
    }
  }

  await clearUserTypingIndicators(userId);

  if (wasOnline) {
    const contactIds = await getContactParticipantIds(userId);
    if (contactIds.length > 0) {
      const payload = buildPresencePayload(
        userId,
        { isOnline: false, lastSeen: now, onlineUntil: null },
        nowMs
      );
      payload.hiddenFor = hiddenPresenceRecipients(
        existing && existing.privacy,
        contactIds
      );
      sseService.broadcastPresence(payload, contactIds);
    }
  }

  return {
    ignored: false,
    isOnline: false,
    lastSeen: now,
  };
}

async function handleSseDisconnect(
  userId,
  connId,
  { registerPromise = null, graceMs = SSE_DISCONNECT_GRACE_MS } = {}
) {
  if (!User || typeof User.updateOne !== 'function' || !connId) return;

  if (registerPromise) {
    await registerPromise.catch(() => {});
  }

  await User.updateOne(
    { _id: userId },
    { $pull: { activeSseConnections: { connId } } }
  ).catch(() => {});

  if (graceMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, graceMs));
  }

  const nowMs = Date.now();
  const now = new Date(nowMs);
  const staleCutoff = new Date(nowMs - SSE_CONNECTION_STALE_MS);

  // Prune any stale connections from crashed workers before checking emptiness.
  await User.updateOne(
    { _id: userId },
    { $pull: { activeSseConnections: { lastPingAt: { $lt: staleCutoff } } } }
  ).catch(() => {});

  if (typeof User.findOneAndUpdate !== 'function') return;

  const updated = await User.findOneAndUpdate(
    {
      _id: userId,
      isOnline: true,
      'activeSseConnections.0': { $exists: false },
    },
    {
      $set: {
        isOnline: false,
        lastActiveDate: now,
        presenceUpdatedAt: now,
        onlineUntil: null,
      },
    },
    { new: true }
  ).catch(() => null);

  if (!updated) return;

  await clearUserTypingIndicators(userId);

  const contactIds = await getContactParticipantIds(userId);
  if (contactIds.length > 0) {
    const payload = buildPresencePayload(
      userId,
      { isOnline: false, lastSeen: now, onlineUntil: null },
      nowMs
    );
    payload.hiddenFor = hiddenPresenceRecipients(
      updated && updated.privacy,
      contactIds
    );
    sseService.broadcastPresence(payload, contactIds);
  }
}

module.exports = {
  PRESENCE_ONLINE_WINDOW_MS,
  SSE_CONNECTION_STALE_MS,
  SSE_DISCONNECT_GRACE_MS,
  generateConnId,
  computeUserPresence,
  buildPresencePayload,
  getContactParticipantIds,
  broadcastPresencePrivacyUpdate,
  clearUserTypingIndicators,
  markUserOnline,
  refreshSseConnection,
  markUserOffline,
  handleSseDisconnect,
};
