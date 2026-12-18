/**
 * SSE stream endpoint for the Cloudflare Workers runtime.
 *
 * GET /api/chat/stream?chatId=...&since=...   (Authorization: Bearer <jwt>)
 *
 * Why this file exists separately from the Express version:
 * Workers has no Node http server and no cross-instance shared memory, so
 * the old in-memory EventEmitter/broadcast path cannot reach streams on other
 * isolates. Instead every open stream polls MongoDB itself (300ms cadence for
 * the live queries, slower stagger for derived state), which is both
 * cross-instance and stateless. Fresh messages are ALSO pushed in 0ms by the
 * in-DO broadcast (same node) and by the cross-node fan-out
 * (services/fanoutService.js → POST /api/internal/fanout-message) — the poll
 * is the safety net, not the primary path. The long-lived response is
 * delivered as a ReadableStream; `cancel()` fires when the client
 * disconnects, so the polling intervals are always torn down.
 */

const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { PrivateChat, Message, User } = require('../models');
const ensureDatabase = require('./db-global.js');
const { JWT_SECRET } = require('../middleware/auth');
const sseService = require('../services/sseService');
const presenceService = require('../services/presenceService');
const callService = require('../services/callService');
const { resolveCorsOrigin } = require('../config/cors');
const { evaluateRateLimit } = require('../middleware/rateLimit');

const encoder = new TextEncoder();

function sseFrame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Never let a DB operation outlive its tick. If the underlying socket is
 * torn down (client disconnect mid-query), the driver promise may never
 * settle — a hanging promise inside an interval callback crashes workerd
 * ("Promise will never complete"). Racing with a timeout keeps the poll loop
 * self-healing instead.
 */
function withTimeout(promise, ms, fallback = null) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

function corsHeadersFor(request) {
  const origin = resolveCorsOrigin(request.headers.get('origin'));
  return origin ? { 'Access-Control-Allow-Origin': origin } : {};
}

function jsonError(error, code, status, request, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(request ? corsHeadersFor(request) : {}),
    ...extraHeaders,
  };
  return new Response(JSON.stringify({ error, code }), { status, headers });
}

async function handleChatStream(request, ctx = null) {
  const url = new URL(request.url);

  // --- rate limit (per IP / route, same rules as the Express middleware) ---
  const rate = evaluateRateLimit({
    method: request.method,
    path: url.pathname,
    headers: request.headers,
  });
  if (rate.limited) {
    return jsonError(rate.rule.message, 'RATE_LIMITED', 429, request, {
      'Retry-After': String(rate.retryAfterSeconds),
    });
  }

  // --- auth (Authorization: Bearer header only — query tokens end up in logs) ---
  let token = null;
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    token = authHeader.slice(7);
  }
  if (!token) return jsonError('Authentication required', 'AUTH_TOKEN_MISSING', 401, request);

  let user;
  try {
    user = jwt.verify(token, JWT_SECRET);
  } catch (_) {
    return jsonError('Invalid or expired authentication token', 'AUTH_TOKEN_INVALID', 401, request);
  }

  const userId = user.userId;
  const chatIdFilter = url.searchParams.get('chatId');
  const since = url.searchParams.get('since');
  const clientId = url.searchParams.get('clientId') || '';
  const clientTs = Number(url.searchParams.get('clientTs')) || 0;
  const connId = presenceService.generateConnId();

  try {
    await ensureDatabase();
  } catch (err) {
    return jsonError('Database connection failed: ' + err.message, 'DB_UNAVAILABLE', 503, request);
  }

  let lastCheckedTime = since ? new Date(since) : new Date();
  let isChecking = false;

  // Dedupe guard: each message id is delivered once per connection.
  const sentIds = new Set();
  const rememberSent = (id) => {
    sentIds.add(id);
    if (sentIds.size > 500) sentIds.clear();
  };

  // Snapshot this user's chat ids (same as the Express version).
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
          if (pid && pid !== userId) {
            contactUserIds.add(pid);
          }
        }
      }
    }
  } catch (err) {
    // Non-fatal: the 300ms poll still delivers everything.
  }

  // Signature of the last typing state pushed per chat (change detection).
  const lastTypingSignature = new Map();

  // Reaction state per message id (no "reactedAt" timestamp exists in the
  // schema, so — like typing above — changes are detected by signature).
  // `lastReactionChat` remembers the chatId of a message whose reactions were
  // all removed, so it drops out of the query result but can still be told
  // apart from "never had reactions".
  const lastReactionSignature = new Map();
  const lastReactionChat = new Map();
  const lastPresenceSignature = new Map();

  let pingInterval = null;
  let syncInterval = null;
  let hasPolledOnce = false;
  let cleanedUp = false;
  let pingCount = 0;
  let registerPromise = null;

  // Poll cadence. 300ms (was 1000ms) cuts cross-node delivery latency ~3x on
  // top of the fan-out push, which makes even the poll path feel instant.
  // The new-message + typing queries run every tick; the conversation list,
  // reactions, edits and presence are refreshed on a slower stagger (they are
  // rare/derived state, and re-querying them every tick only burns DO time).
  const POLL_INTERVAL_MS = 300;
  const CHAT_REFRESH_TICKS = 5; //   ~1.5s
  const SECONDARY_TICKS = 4; //     ~1.2s

  // Cached conversation list between refreshes (the connect-time snapshot
  // covers existing chats; a newly created one is discovered within ~1.5s).
  let cachedChatIds = [];
  let cachedPollContactIds = new Set();
  let tickCount = 0;

  let onSameInstanceMessage = null;
  let onSameInstanceReadReceipt = null;
  let onSameInstanceTyping = null;
  let onSameInstanceReaction = null;
  let onSameInstanceMessageEdit = null;
  let onSameInstanceMessageDeleted = null;
  let onSameInstancePresence = null;
  let onSameInstanceCallSignal = null;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (pingInterval) clearInterval(pingInterval);
    if (syncInterval) clearInterval(syncInterval);
    if (onSameInstanceMessage) sseService.off('new_message', onSameInstanceMessage);
    if (onSameInstanceReadReceipt) sseService.off('message_read', onSameInstanceReadReceipt);
    if (onSameInstanceTyping) sseService.off('typing', onSameInstanceTyping);
    if (onSameInstanceReaction) sseService.off('message_reaction', onSameInstanceReaction);
    if (onSameInstanceMessageEdit) sseService.off('message_edit', onSameInstanceMessageEdit);
    if (onSameInstanceMessageDeleted) sseService.off('message_deleted', onSameInstanceMessageDeleted);
    if (onSameInstancePresence) sseService.off('presence', onSameInstancePresence);
    if (onSameInstanceCallSignal) sseService.off('call_signal', onSameInstanceCallSignal);

    const disconnectTask = presenceService
      .handleSseDisconnect(userId, connId, { registerPromise })
      .catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(disconnectTask);
    }
  };

  const matchesUserChat = (cid, participantIds) => {
    if (
      Array.isArray(participantIds) &&
      participantIds.some((p) => p && p.toString() === userId)
    ) {
      userChatIds.add(cid);
      return true;
    }
    return userChatIds.has(cid);
  };

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event, data) => {
        if (cleanedUp) return;
        try {
          controller.enqueue(encoder.encode(sseFrame(event, data)));
        } catch (_) {
          cleanup();
        }
      };

      // Handshake (same payload as the Express version)
      send('connected', {
        status: 'connected',
        userId,
        chatId: chatIdFilter || 'all',
        timestamp: new Date().toISOString(),
      });

      registerPromise = presenceService
        .markUserOnline(userId, { connId, clientId, clientTs })
        .catch(() => {});

      // Instant 0ms in-memory push inside the single SafeBlogDO isolate:
      // avoids waiting up to 1-2s for the MongoDB poll tick.
      onSameInstanceMessage = (msg, participantIds) => {
        if (!msg || !msg.chatId) return;
        // Own messages already come back in the HTTP response - except call
        // history entries, which the SERVER writes on the caller's behalf.
        if (
          msg.senderId &&
          msg.senderId.toString() === userId &&
          msg.messageType !== 'call'
        ) {
          return;
        }
        const cid = msg.chatId.toString();
        if (!matchesUserChat(cid, participantIds)) return;
        if (chatIdFilter && chatIdFilter !== cid) return;
        const mid = msg._id ? msg._id.toString() : null;
        if (!mid || sentIds.has(mid)) return;
        rememberSent(mid);
        send('new_message', msg);
      };
      sseService.on('new_message', onSameInstanceMessage);

      onSameInstanceReadReceipt = (receipt, participantIds) => {
        if (!receipt || !receipt.chatId || !receipt.readBy) return;
        if (receipt.readBy.toString() === userId) return;
        const cid = receipt.chatId.toString();
        if (!matchesUserChat(cid, participantIds)) return;
        if (chatIdFilter && chatIdFilter !== cid) return;
        const ids = Array.isArray(receipt.messageIds)
          ? receipt.messageIds.map((id) => id.toString())
          : [];
        if (ids.length === 0) return;
        send('message_read', {
          chatId: cid,
          messageIds: ids,
          timestamp: receipt.readAt || new Date().toISOString(),
        });
      };
      sseService.on('message_read', onSameInstanceReadReceipt);

      onSameInstanceTyping = (event, participantIds) => {
        if (!event || !event.chatId || !event.userId) return;
        if (event.userId.toString() === userId) return;
        const cid = event.chatId.toString();
        if (!matchesUserChat(cid, participantIds)) return;
        if (chatIdFilter && chatIdFilter !== cid) return;
        if (event.typing && event.until) {
          lastTypingSignature.set(
            cid,
            `${event.userId.toString()}:${new Date(event.until).getTime()}`
          );
        } else {
          lastTypingSignature.set(cid, '');
        }
        send('typing', {
          chatId: cid,
          userId: event.userId.toString(),
          typing: !!event.typing,
          until: event.until ? new Date(event.until).toISOString() : null,
        });
      };
      sseService.on('typing', onSameInstanceTyping);

      onSameInstanceReaction = (reactionData, participantIds) => {
        if (!chatIdFilter || !reactionData || !reactionData.chatId || !reactionData.messageId) {
          return;
        }
        const cid = reactionData.chatId.toString();
        if (!matchesUserChat(cid, participantIds)) return;
        if (chatIdFilter !== cid) return;
        const mid = reactionData.messageId.toString();
        const reactionList = reactionData.reactions || [];
        const signature = reactionList
          .map((r) => `${r.user ? r.user.toString() : ''}:${r.emoji || ''}`)
          .sort()
          .join(',');
        lastReactionChat.set(mid, cid);
        lastReactionSignature.set(mid, signature);
        send('message_reaction', {
          messageId: mid,
          chatId: cid,
          reactions: reactionList,
        });
      };
      sseService.on('message_reaction', onSameInstanceReaction);

      onSameInstanceMessageEdit = (edit, participantIds) => {
        if (!edit || !edit.chatId || !edit.messageId) return;
        const cid = edit.chatId.toString();
        if (!matchesUserChat(cid, participantIds)) return;
        if (chatIdFilter && chatIdFilter !== cid) return;
        send('message_edit', {
          messageId: edit.messageId.toString(),
          chatId: cid,
          text: edit.text || '',
          isEdited: true,
          editedAt: edit.editedAt || new Date().toISOString(),
        });
      };
      sseService.on('message_edit', onSameInstanceMessageEdit);

      onSameInstanceMessageDeleted = (event) => {
        if (!event || !event.chatId || !event.messageId) return;
        const cid = event.chatId.toString();
        if (!matchesUserChat(cid, participantIds)) return;
        if (chatIdFilter && chatIdFilter !== cid) return;
        send('message_deleted', {
          chatId: cid,
          messageId: event.messageId.toString(),
          deletedAt: event.deletedAt || new Date().toISOString(),
        });
      };
      sseService.on('message_deleted', onSameInstanceMessageDeleted);

      onSameInstancePresence = (event, participantIds) => {
        if (!event || !event.userId) return;
        const contactId = event.userId.toString();
        if (contactId === userId) return;
        const isRecipient = Array.isArray(participantIds)
          ? participantIds.some((p) => p && p.toString() === userId)
          : contactUserIds.has(contactId);
        if (!isRecipient) return;
        contactUserIds.add(contactId);
        const lastSeenIso = event.lastSeen
          ? new Date(event.lastSeen).toISOString()
          : '';
        const hidden =
          Array.isArray(event.hiddenFor) &&
          event.hiddenFor.some((x) => x && x.toString() === userId);
        lastPresenceSignature.set(
          contactId,
          hidden ? '0:' : `${event.isOnline ? 1 : 0}:${lastSeenIso}`
        );
        send('presence', {
          userId: contactId,
          isOnline: hidden ? false : !!event.isOnline,
          lastSeen: hidden ? null : event.lastSeen || null,
          onlineUntil: hidden ? null : event.onlineUntil || null,
          onlineTtlMs: hidden ? 0 : event.onlineTtlMs || 0,
          timestamp: event.timestamp || new Date().toISOString(),
        });
      };
      sseService.on('presence', onSameInstancePresence);

      // Voice/video call signalling (invite / offer / answer / ice / status):
      // instant on this node, MongoDB poll for signals created on other nodes.
      const callPump = callService.createSignalPump(userId, send);
      onSameInstanceCallSignal = (sig) => callPump.onSignal(sig);
      sseService.on('call_signal', onSameInstanceCallSignal);

      // Keep-alive ping every 10s (detects dead sockets faster & keeps proxies open);
      // refresh DB connection lease every 20s.
      pingInterval = setInterval(() => {
        send('ping', { time: Date.now() });
        pingCount++;
        if (!cleanedUp && pingCount % 2 === 0) {
          presenceService.refreshSseConnection(userId, connId).catch(() => {});
        }
      }, 10000);

      syncInterval = setInterval(async () => {
        if (isChecking || cleanedUp) return;
        isChecking = true;
        try {
          tickCount += 1;
          const now = new Date();

          // Call signals first: they are the most latency-sensitive event.
          if (tickCount % 2 === 0) {
            await withTimeout(callPump.poll().catch(() => {}), 3000);
          }
          const querySince = hasPolledOnce
            ? new Date(lastCheckedTime.getTime() - 2000)
            : lastCheckedTime;

          // 1. This user's chats — refreshed on a stagger, reused otherwise.
          if (cachedChatIds.length === 0 || tickCount % CHAT_REFRESH_TICKS === 0) {
            const queryChats = { participants: userId };
            if (chatIdFilter && mongoose.Types.ObjectId.isValid(chatIdFilter)) {
              queryChats._id = chatIdFilter;
            }
            const userChats = (await withTimeout(
              PrivateChat.find(queryChats).select('_id participants').lean(),
              4000,
              []
            )) || [];
            cachedChatIds = userChats.map((c) => c._id);
            cachedPollContactIds = new Set();
            for (const c of userChats) {
              userChatIds.add(c._id.toString());
              if (Array.isArray(c.participants)) {
                for (const p of c.participants) {
                  const pid = p && p._id ? p._id.toString() : p ? p.toString() : '';
                  if (pid && pid !== userId) {
                    cachedPollContactIds.add(pid);
                    contactUserIds.add(pid);
                  }
                }
              }
            }
          }
          const chatIds = cachedChatIds;
          const pollContactIds = cachedPollContactIds;

          if (chatIds.length > 0) {
            // 2. New messages from others since last check (safety net for
            //    anything missed by the 0ms in-memory push; deduped by sentIds)
            const newMessages = (await withTimeout(Message.find({
              chatId: { $in: chatIds },
              // ...plus our own call-history entries (written by the server).
              $or: [
                { senderId: { $ne: userId } },
                { senderId: userId, messageType: 'call' },
              ],
              createdAt: { $gt: querySince },
            })
              .populate('replyTo', 'text senderId imageUrl messageType fileName fileMimeType voiceDuration')
              .sort({ createdAt: 1 }), 4000, [])) || [];

            for (const msg of newMessages) {
              const mid = msg._id.toString();
              if (sentIds.has(mid)) continue;
              rememberSent(mid);
              send('new_message', msg);
            }

            // 3. Read receipts for our own messages
            const recentlyReadMessages = (await withTimeout(Message.find({
              chatId: { $in: chatIds },
              senderId: userId,
              isRead: true,
              readAt: { $gt: lastCheckedTime },
            }).select('_id chatId readAt'), 4000, [])) || [];

            if (recentlyReadMessages.length > 0) {
              const chatGroups = {};
              for (const m of recentlyReadMessages) {
                const cid = m.chatId.toString();
                if (!chatGroups[cid]) chatGroups[cid] = [];
                chatGroups[cid].push(m._id);
              }
              for (const [cId, msgIds] of Object.entries(chatGroups)) {
                send('message_read', {
                  chatId: cId,
                  messageIds: msgIds,
                  timestamp: now.toISOString(),
                });
              }
            }

            // 4. Typing indicator state (the Express version received this
            //    through the in-memory EventEmitter — impossible on Workers,
            //    so the flag is polled here instead).
            const typingChats = (await withTimeout(PrivateChat.find({
              _id: { $in: chatIds },
              typingBy: { $ne: null },
              typingUntil: { $gt: now },
            })
              .select('_id typingBy typingUntil')
              .lean(), 4000, [])) || [];

            const activeTyping = new Set();
            for (const tc of typingChats) {
              if (!tc.typingBy || tc.typingBy.toString() === userId) continue;
              activeTyping.add(tc._id.toString());
              const signature = `${tc.typingBy.toString()}:${new Date(tc.typingUntil).getTime()}`;
              const previous = lastTypingSignature.get(tc._id.toString());
              if (previous === signature) continue;
              lastTypingSignature.set(tc._id.toString(), signature);
              if (!chatIdFilter || chatIdFilter === tc._id.toString()) {
                send('typing', {
                  chatId: tc._id.toString(),
                  userId: tc.typingBy.toString(),
                  typing: true,
                  until: new Date(tc.typingUntil).toISOString(),
                });
              }
            }
            // Chats whose typing flag expired/cleared -> emit a stop event
            for (const [cid, signature] of lastTypingSignature.entries()) {
              if (activeTyping.has(cid) || signature === '') continue;
              lastTypingSignature.set(cid, '');
              if (!chatIdFilter || chatIdFilter === cid) {
                send('typing', { chatId: cid, userId: null, typing: false, until: null });
              }
            }

            // 5. Emoji reaction changes. The Express path pushed these via an
            //    in-memory EventEmitter that never reaches a Workers stream,
            //    so the reactions of the OPEN conversation are polled here
            //    instead (only the conversation screen renders reactions, so
            //    a global stream has nothing to update — see the chatIdFilter
            //    guard below). Same signature/diff approach as typing.
            // Staggered (tickCount % SECONDARY_TICKS) because reactions are
            // rare — the first poll of a connection still runs to heal state.
            if (chatIdFilter && (tickCount <= 1 || tickCount % SECONDARY_TICKS === 0)) {
              const reactedMessages = (await withTimeout(Message.find({
                chatId: { $in: chatIds },
                'reactions.0': { $exists: true },
              })
                .sort({ timestamp: -1 })
                .limit(30)
                .select('_id chatId reactions')
                .lean(), 4000, [])) || [];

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
                // may have fetched the history a moment before connecting, and
                // the event is idempotent (it replaces the reaction list), so
                // re-pushing simply heals anything that changed in between.
                if (lastReactionSignature.get(mid) === signature) continue;
                lastReactionSignature.set(mid, signature);

                send('message_reaction', {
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
                  send('message_reaction', {
                    messageId: mid,
                    chatId: cid,
                    reactions: [],
                  });
                }
              }
            }

            // 6. Message edits (the 1-minute edit window) — same reason as
            //    reactions: the client that edited already shows the new text
            //    optimistically, only the other participant is forwarded.
            // Staggered like reactions: edits are rare, and each one is also
            // pushed to this node's clients through the fan-out path.
            const editedMessages =
              tickCount <= 1 || tickCount % SECONDARY_TICKS === 0
                ? (await withTimeout(Message.find({
                    chatId: { $in: chatIds },
                    senderId: { $ne: userId },
                    isEdited: true,
                    editedAt: { $gt: lastCheckedTime },
                  })
                    .select('_id chatId text isEdited editedAt'), 4000, [])) || []
                : [];

            for (const m of editedMessages) {
              if (!chatIdFilter || chatIdFilter === m.chatId.toString()) {
                send('message_edit', {
                  messageId: m._id.toString(),
                  chatId: m.chatId.toString(),
                  text: m.text || '',
                  isEdited: true,
                  editedAt: m.editedAt ? new Date(m.editedAt).toISOString() : now.toISOString(),
                });
              }
            }
          }

          // 7. Contact presence changes (cross-instance + lease expiry). Presence is
          //    pushed to same-node clients instantly by the presence listener;
          //    this poll is the cross-instance safety net, so it runs on the
          //    secondary stagger.
          if (
            pollContactIds.size > 0 &&
            User &&
            typeof User.find === 'function' &&
            tickCount % SECONDARY_TICKS === 0
          ) {
            const contacts = (await withTimeout(
              User.find({ _id: { $in: Array.from(pollContactIds) } })
                .select('_id isOnline lastActiveDate onlineUntil presenceUpdatedAt')
                .lean(),
              4000,
              []
            )) || [];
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
              send('presence', presenceService.buildPresencePayload(cid, presence, nowMs));
            }
          }

          lastCheckedTime = now;
          hasPolledOnce = true;
        } catch (err) {
          // Quietly log and continue — a transient DB error must not kill
          // the stream; the next tick retries.
          console.error('[SSE db-sync] error:', err.message);
        } finally {
          isChecking = false;
        }
      }, POLL_INTERVAL_MS);
    },

    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...corsHeadersFor(request),
    },
  });
}

module.exports = { handleChatStream };