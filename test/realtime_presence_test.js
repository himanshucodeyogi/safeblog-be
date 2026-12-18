/**
 * Tests for real-time online/offline presence:
 *   1. Explicit offline (POST /api/chat/presence/offline) immediately marks user
 *      offline, clears active typing indicators, and pushes `presence` + `typing`
 *      events in 0ms to connected SSE contacts.
 *   2. Abrupt SSE disconnect (app force-killed without /offline) marks user
 *      offline after the short grace window and pushes `presence` to contacts.
 *   3. Quick SSE reconnect / screen switch within the grace window keeps the
 *      user online with zero flicker.
 *   4. Out-of-order stale offline request (older clientTs) is ignored after a
 *      newer online heartbeat/connect.
 *   5. Cross-instance 1s DB poll in api/sse-handler.js detects presence changes
 *      written by another Worker and pushes `event: presence`.
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');

const { JWT_SECRET } = require('../middleware/auth');
const sseService = require('../services/sseService');

function createInMemoryStore(userA, userB, chatId) {
  const users = new Map([
    [
      userA,
      {
        _id: userA,
        username: 'userx',
        displayName: 'User X',
        isOnline: false,
        lastActiveDate: null,
        presenceUpdatedAt: null,
        onlineUntil: null,
        lastPresenceClientId: '',
        lastPresenceClientTs: 0,
        activeSseConnections: [],
      },
    ],
    [
      userB,
      {
        _id: userB,
        username: 'usery',
        displayName: 'User Y',
        isOnline: false,
        lastActiveDate: null,
        presenceUpdatedAt: null,
        onlineUntil: null,
        lastPresenceClientId: '',
        lastPresenceClientTs: 0,
        activeSseConnections: [],
      },
    ],
  ]);

  const chats = [
    {
      _id: chatId,
      participants: [userA, userB],
      typingBy: null,
      typingUntil: null,
      async save() {},
    },
  ];

  function matchesFilter(doc, filter) {
    if (!filter) return true;
    if (filter._id && doc._id.toString() !== filter._id.toString()) return false;
    if (filter.isOnline !== undefined && doc.isOnline !== filter.isOnline) return false;
    if (filter['activeSseConnections.connId']) {
      const cid = filter['activeSseConnections.connId'];
      if (!doc.activeSseConnections.some((c) => c.connId === cid)) return false;
    }
    if (filter['activeSseConnections.0'] && filter['activeSseConnections.0'].$exists === false) {
      if (doc.activeSseConnections.length > 0) return false;
    }
    if (Array.isArray(filter.$or)) {
      const ok = filter.$or.some((cond) => {
        if (cond.lastPresenceClientId && cond.lastPresenceClientId.$ne !== undefined) {
          return doc.lastPresenceClientId !== cond.lastPresenceClientId.$ne;
        }
        if (cond.lastPresenceClientTs && cond.lastPresenceClientTs.$lte !== undefined) {
          return (doc.lastPresenceClientTs || 0) <= cond.lastPresenceClientTs.$lte;
        }
        if (cond.lastPresenceClientTs && cond.lastPresenceClientTs.$exists === false) {
          return doc.lastPresenceClientTs === undefined;
        }
        return false;
      });
      if (!ok) return false;
    }
    return true;
  }

  function applyUpdate(doc, update) {
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        if (k === 'activeSseConnections.$.lastPingAt') {
          if (doc.activeSseConnections.length > 0) {
            doc.activeSseConnections[doc.activeSseConnections.length - 1].lastPingAt = v;
          }
        } else {
          doc[k] = v;
        }
      }
    }
    if (update.$pull && update.$pull.activeSseConnections) {
      const cond = update.$pull.activeSseConnections;
      doc.activeSseConnections = doc.activeSseConnections.filter((c) => {
        if (cond.connId && c.connId === cond.connId) return false;
        if (cond.clientId && c.clientId === cond.clientId) return false;
        if (cond.lastPingAt && cond.lastPingAt.$lt && new Date(c.lastPingAt) < cond.lastPingAt.$lt) {
          return false;
        }
        if (Array.isArray(cond.$or)) {
          for (const sub of cond.$or) {
            if (sub.connId && c.connId === sub.connId) return false;
            if (sub.lastPingAt && sub.lastPingAt.$lt && new Date(c.lastPingAt) < sub.lastPingAt.$lt) {
              return false;
            }
          }
        }
        return true;
      });
    }
    if (update.$push && update.$push.activeSseConnections) {
      const pushSpec = update.$push.activeSseConnections;
      const items = Array.isArray(pushSpec.$each) ? pushSpec.$each : [pushSpec];
      doc.activeSseConnections.push(...items);
    }
  }

  const UserModel = {
    findById(id) {
      const doc = users.get(id.toString()) || null;
      const clone = doc ? { ...doc, activeSseConnections: [...doc.activeSseConnections] } : null;
      return {
        select() {
          return {
            lean: async () => clone,
          };
        },
        lean: async () => clone,
      };
    },
    find(query) {
      const ids = query?._id?.$in ? query._id.$in.map((x) => x.toString()) : Array.from(users.keys());
      const list = ids
        .map((id) => users.get(id))
        .filter(Boolean)
        .map((u) => ({ ...u, activeSseConnections: [...u.activeSseConnections] }));
      return {
        select() {
          return {
            lean: async () => list,
          };
        },
      };
    },
    async updateOne(filter, update) {
      const doc = users.get(filter._id.toString());
      if (!doc || !matchesFilter(doc, filter)) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      applyUpdate(doc, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async findOneAndUpdate(filter, update) {
      const doc = users.get(filter._id.toString());
      if (!doc || !matchesFilter(doc, filter)) return null;
      applyUpdate(doc, update);
      return { ...doc };
    },
  };

  const PrivateChatModel = {
    find(query) {
      const matched = chats.filter((c) => {
        if (query._id && c._id.toString() !== query._id.toString()) return false;
        if (query.participants && !c.participants.includes(query.participants.toString())) {
          return false;
        }
        if (query.typingBy && c.typingBy !== query.typingBy.toString()) return false;
        if (query.typingUntil && query.typingUntil.$gt) {
          if (!c.typingUntil || new Date(c.typingUntil) <= query.typingUntil.$gt) return false;
        }
        return true;
      });
      return {
        select() {
          return {
            lean: async () => matched,
            then: (res, rej) => Promise.resolve(matched).then(res, rej),
          };
        },
      };
    },
  };

  const MessageModel = {
    find() {
      return {
        populate: () => ({ sort: async () => [] }),
        select: async () => [],
        sort: () => ({
          limit: () => ({
            select: () => ({ lean: async () => [] }),
          }),
        }),
      };
    },
  };

  return { users, chats, UserModel, PrivateChatModel, MessageModel };
}

function parseSseEvents(text) {
  const events = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue;
    const ev = block.match(/event:\s*(\S+)/);
    const data = block.match(/data:\s*(.*)/);
    if (ev && data) {
      events.push({ event: ev[1], data: JSON.parse(data[1]) });
    }
  }
  return events;
}

async function readUntil(reader, predicate, timeoutMs = 2500) {
  const decoder = new TextDecoder();
  const collected = [];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(20, deadline - Date.now());
    const chunk = await Promise.race([
      reader.read(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('SSE read timeout')), remaining)),
    ]);
    if (chunk.done) break;
    const parsed = parseSseEvents(decoder.decode(chunk.value));
    collected.push(...parsed);
    if (predicate(collected)) return collected;
  }
  throw new Error(`Predicate not satisfied within ${timeoutMs}ms. Got: ${JSON.stringify(collected)}`);
}

(async () => {
  const userX = '507f1f77bcf86cd799439012';
  const userY = '507f1f77bcf86cd799439013';
  const chatId = '507f1f77bcf86cd799439011';

  const store = createInMemoryStore(userX, userY, chatId);

  const dbGlobalPath = require.resolve('../api/db-global.js');
  const modelsPath = require.resolve('../models');
  const presencePath = require.resolve('../services/presenceService.js');
  const sseHandlerPath = require.resolve('../api/sse-handler.js');
  const controllerPath = require.resolve('../controllers/chatController.js');

  delete require.cache[presencePath];
  delete require.cache[sseHandlerPath];
  delete require.cache[controllerPath];

  require.cache[dbGlobalPath] = {
    id: dbGlobalPath,
    filename: dbGlobalPath,
    loaded: true,
    exports: async () => {},
  };
  require.cache[modelsPath] = {
    id: modelsPath,
    filename: modelsPath,
    loaded: true,
    exports: {
      User: store.UserModel,
      PrivateChat: store.PrivateChatModel,
      Message: store.MessageModel,
    },
  };

  const presenceService = require('../services/presenceService');
  const { handleChatStream } = require('../api/sse-handler');
  const chatController = require('../controllers/chatController');

  // 1. User Y opens SSE stream for chat with User X
  const tokenY = jwt.sign({ userId: userY, mode: 'SECRET' }, JWT_SECRET);
  const resY = await handleChatStream(
    new Request(`https://example.test/api/chat/stream?chatId=${chatId}`, {
      headers: { Authorization: `Bearer ${tokenY}` },
    })
  );
  assert.strictEqual(resY.status, 200);
  const readerY = resY.body.getReader();

  const initEvents = await readUntil(readerY, (evs) => evs.some((e) => e.event === 'connected'));
  assert(initEvents.some((e) => e.event === 'connected'));

  // 2. User X comes online via heartbeat -> User Y receives presence(isOnline: true) in <200ms
  const tOnline = Date.now();
  await chatController.heartbeatPresence(
    { user: { userId: userX }, body: { clientId: 'phone_x', clientTs: 100 } },
    { status: () => ({ json: () => {} }) }
  );
  const onlineEvents = await readUntil(
    readerY,
    (evs) => evs.some((e) => e.event === 'presence' && e.data.userId === userX && e.data.isOnline === true),
    500
  );
  assert(onlineEvents.some((e) => e.event === 'presence' && e.data.isOnline === true));
  console.log(`PASS  User X online pushed to User Y in ${Date.now() - tOnline}ms`);

  // 3. User X is typing, then closes app -> offlinePresence clears typing AND pushes offline in <200ms
  store.chats[0].typingBy = userX;
  store.chats[0].typingUntil = new Date(Date.now() + 5000);

  const tOffline = Date.now();
  await chatController.offlinePresence(
    { user: { userId: userX }, body: { clientId: 'phone_x', clientTs: 101 } },
    { status: () => ({ json: () => {} }) }
  );
  const offlineEvents = await readUntil(
    readerY,
    (evs) =>
      evs.some((e) => e.event === 'typing' && e.data.typing === false) &&
      evs.some((e) => e.event === 'presence' && e.data.userId === userX && e.data.isOnline === false),
    500
  );
  assert.strictEqual(store.users.get(userX).isOnline, false);
  assert.strictEqual(store.chats[0].typingBy, null);
  assert(offlineEvents.some((e) => e.event === 'presence' && e.data.isOnline === false));
  console.log(`PASS  Explicit offline cleared typing & pushed offline to User Y in ${Date.now() - tOffline}ms`);

  // 4. Stale out-of-order offline request (clientTs=100 < 200) is ignored after newer online (clientTs=200)
  await chatController.heartbeatPresence(
    { user: { userId: userX }, body: { clientId: 'phone_x', clientTs: 200 } },
    { status: () => ({ json: () => {} }) }
  );
  await readUntil(
    readerY,
    (evs) => evs.some((e) => e.event === 'presence' && e.data.isOnline === true),
    500
  );
  let staleResp = null;
  await chatController.offlinePresence(
    { user: { userId: userX }, body: { clientId: 'phone_x', clientTs: 150 } },
    { status: () => ({ json: (b) => { staleResp = b; } }) }
  );
  assert.strictEqual(staleResp.ignored, true);
  assert.strictEqual(store.users.get(userX).isOnline, true);
  console.log('PASS  Stale out-of-order offline request ignored');

  // 5. Quick SSE reconnect / screen switch within grace window keeps user online (zero flicker)
  await presenceService.markUserOnline(userX, { connId: 'conn_1', clientId: 'phone_x', clientTs: 201 });
  await presenceService.markUserOnline(userX, { connId: 'conn_2', clientId: 'phone_x', clientTs: 202 });
  await presenceService.handleSseDisconnect(userX, 'conn_1', { graceMs: 50 });
  assert.strictEqual(store.users.get(userX).isOnline, true);
  console.log('PASS  Screen-switch SSE swap keeps user online with zero flicker');

  // 6. Abrupt SSE disconnect (force-kill without /offline) marks user offline after grace window
  await presenceService.handleSseDisconnect(userX, 'conn_2', { graceMs: 50 });
  const abruptEvents = await readUntil(
    readerY,
    (evs) => evs.some((e) => e.event === 'presence' && e.data.userId === userX && e.data.isOnline === false),
    500
  );
  assert.strictEqual(store.users.get(userX).isOnline, false);
  assert(abruptEvents.some((e) => e.event === 'presence' && e.data.isOnline === false));
  console.log('PASS  Abrupt SSE disconnect marks user offline & notifies User Y');

  // 7. Cross-instance 1s DB poll detects presence change written directly to DB (no sseService emit)
  const xDoc = store.users.get(userX);
  xDoc.isOnline = true;
  xDoc.lastActiveDate = new Date();
  xDoc.presenceUpdatedAt = new Date();
  xDoc.onlineUntil = new Date(Date.now() + 45000);

  const crossInstanceEvents = await readUntil(
    readerY,
    (evs) => evs.some((e) => e.event === 'presence' && e.data.userId === userX && e.data.isOnline === true),
    2000
  );
  assert(crossInstanceEvents.some((e) => e.event === 'presence' && e.data.isOnline === true));
  console.log('PASS  Cross-instance 1s DB poll pushes presence change to User Y');

  await readerY.cancel();
  console.log('\nAll real-time presence backend tests passed!');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
