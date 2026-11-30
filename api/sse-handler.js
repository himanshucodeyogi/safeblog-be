/**
 * SSE stream endpoint for the Cloudflare Workers runtime.
 *
 * GET /api/chat/stream?chatId=...&since=...&token=...
 *
 * Why this file exists separately from the Express version:
 * Workers has no Node http server and no cross-instance shared memory, so
 * the old in-memory EventEmitter/broadcast path is meaningless here. Instead
 * every open stream polls MongoDB itself (1s cadence, exactly the same
 * queries and payloads the Vercel db-sync fallback already used), which is
 * both cross-instance and stateless. The long-lived response is delivered
 * as a ReadableStream; `cancel()` fires when the client disconnects, so the
 * polling intervals are always torn down.
 */

const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { PrivateChat, Message } = require('../models');
const ensureDatabase = require('./db-global.js');
const { JWT_SECRET } = require('../middleware/auth');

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

function jsonError(error, code, status) {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });
}

async function handleChatStream(request) {
  const url = new URL(request.url);

  // --- auth (Bearer header or ?token= — EventSource cannot set headers) ---
  let token = null;
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    token = authHeader.slice(7);
  } else if (url.searchParams.get('token')) {
    token = url.searchParams.get('token');
  }
  if (!token) return jsonError('Authentication required', 'AUTH_TOKEN_MISSING', 401);

  let user;
  try {
    user = jwt.verify(token, JWT_SECRET);
  } catch (_) {
    return jsonError('Invalid or expired authentication token', 'AUTH_TOKEN_INVALID', 401);
  }

  const userId = user.userId;
  const chatIdFilter = url.searchParams.get('chatId');
  const since = url.searchParams.get('since');

  try {
    await ensureDatabase();
  } catch (err) {
    return jsonError('Database connection failed: ' + err.message, 'DB_UNAVAILABLE', 503);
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
  try {
    const userChats = await PrivateChat.find({ participants: userId })
      .select('_id')
      .lean();
    userChatIds = new Set(userChats.map((c) => c._id.toString()));
  } catch (err) {
    // Non-fatal: the 1s poll still delivers everything.
  }

  // Signature of the last typing state pushed per chat (change detection).
  const lastTypingSignature = new Map();

  let pingInterval = null;
  let syncInterval = null;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event, data) => {
        try {
          controller.enqueue(encoder.encode(sseFrame(event, data)));
        } catch (_) {
          // stream closed — cleanup happens in cancel()
        }
      };

      // Handshake (same payload as the Express version)
      send('connected', {
        status: 'connected',
        userId,
        chatId: chatIdFilter || 'all',
        timestamp: new Date().toISOString(),
      });

      // Keep-alive ping every 20s (proxies/load balancers drop idle streams)
      pingInterval = setInterval(() => send('ping', { time: Date.now() }), 20000);

      syncInterval = setInterval(async () => {
        if (isChecking) return;
        isChecking = true;
        try {
          const now = new Date();

          // 1. This user's chats
          const queryChats = { participants: userId };
          if (chatIdFilter && mongoose.Types.ObjectId.isValid(chatIdFilter)) {
            queryChats._id = chatIdFilter;
          }
          const userChats = (await withTimeout(PrivateChat.find(queryChats).select('_id'), 4000, [])) || [];
          const chatIds = userChats.map((c) => c._id);

          if (chatIds.length > 0) {
            // 2. New messages from others since last check
            const newMessages = (await withTimeout(Message.find({
              chatId: { $in: chatIds },
              senderId: { $ne: userId },
              createdAt: { $gt: lastCheckedTime },
            })
              .populate('replyTo', 'text senderId')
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
          }

          lastCheckedTime = now;
        } catch (err) {
          // Quietly log and continue — a transient DB error must not kill
          // the stream; the next tick retries.
          console.error('[SSE db-sync] error:', err.message);
        } finally {
          isChecking = false;
        }
      }, 1000);
    },

    cancel() {
      if (pingInterval) clearInterval(pingInterval);
      if (syncInterval) clearInterval(syncInterval);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

module.exports = { handleChatStream };