/**
 * Unit test for instant message delivery & non-blocking send response:
 *   1. api/sse-handler.js pushes new_message / typing / message_read /
 *      message_reaction / message_edit in 0ms via sseService (no 1s DB poll wait)
 *      and cleans up all listeners on stream cancel().
 *   2. controllers/chatController.js sendMessage returns HTTP 201 immediately
 *      without waiting for slow FCM push, scheduling it via req.waitUntil.
 *   3. api/express-compat.js exposes req.waitUntil safely.
 */
const assert = require('assert');
const path = require('path');
const jwt = require('jsonwebtoken');

const { JWT_SECRET } = require('../middleware/auth');
const sseService = require('../services/sseService');

async function testSseInstantPushAndCleanup() {
  // Stub models + db-global before requiring api/sse-handler.js
  const dbGlobalPath = require.resolve('../api/db-global.js');
  const modelsPath = require.resolve('../models');

  require.cache[dbGlobalPath] = {
    id: dbGlobalPath,
    filename: dbGlobalPath,
    loaded: true,
    exports: async () => {},
  };

  const chatId = '507f1f77bcf86cd799439011';
  const userA = '507f1f77bcf86cd799439012';
  const userB = '507f1f77bcf86cd799439013';

  require.cache[modelsPath] = {
    id: modelsPath,
    filename: modelsPath,
    loaded: true,
    exports: {
      PrivateChat: {
        find: () => ({
          select: () => ({
            lean: async () => [{ _id: chatId }],
          }),
        }),
      },
      Message: {
        find: () => ({
          populate: () => ({ sort: async () => [] }),
          select: async () => [],
          sort: () => ({
            limit: () => ({
              select: () => ({ lean: async () => [] }),
            }),
          }),
        }),
      },
    },
  };

  const { handleChatStream } = require('../api/sse-handler');
  const tokenB = jwt.sign({ userId: userB, mode: 'SECRET' }, JWT_SECRET);
  const req = new Request(
    `https://example.test/api/chat/stream?chatId=${chatId}`,
    { headers: { Authorization: `Bearer ${tokenB}` } }
  );

  const beforeListeners = sseService.listenerCount('new_message');
  const res = await handleChatStream(req);
  assert.strictEqual(res.status, 200);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  // Read initial connected handshake
  const first = await reader.read();
  const firstText = decoder.decode(first.value);
  assert(firstText.includes('event: connected'), 'expected connected event');

  // Broadcast a message from userA -> userB must receive it in <100ms (0ms push)
  const t0 = Date.now();
  sseService.broadcastNewMessage(
    {
      _id: 'msg_instant_1',
      chatId,
      senderId: userA,
      text: 'instant hello',
      timestamp: new Date().toISOString(),
    },
    [userA, userB]
  );

  const second = await Promise.race([
    reader.read(),
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error('SSE instant push timed out')), 250)
    ),
  ]);
  const elapsed = Date.now() - t0;
  const secondText = decoder.decode(second.value);
  assert(secondText.includes('event: new_message'), 'expected new_message event');
  assert(secondText.includes('instant hello'), 'expected message payload');
  assert(elapsed < 200, `expected <200ms instant push, got ${elapsed}ms`);

  // Typing event also arrives immediately
  sseService.broadcastTyping(
    { chatId, userId: userA, typing: true, until: new Date(Date.now() + 5000) },
    [userA, userB]
  );
  const third = await Promise.race([
    reader.read(),
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error('SSE typing push timed out')), 250)
    ),
  ]);
  assert(decoder.decode(third.value).includes('event: typing'));

  // Cancel stream and verify all sseService listeners are cleaned up
  await reader.cancel();
  assert.strictEqual(
    sseService.listenerCount('new_message'),
    beforeListeners,
    'new_message listener leaked after cancel'
  );
  console.log(`PASS  SSE instant push (${elapsed}ms) + clean listener teardown`);
}

async function testNonBlockingFcmInSendMessage() {
  const modelsPath = require.resolve('../models');
  const fcmPath = require.resolve('../services/fcmService');
  const controllerPath = require.resolve('../controllers/chatController');

  delete require.cache[controllerPath];

  const chatId = '507f1f77bcf86cd799439011';
  const userA = '507f1f77bcf86cd799439012';
  const userB = '507f1f77bcf86cd799439013';

  let fcmStarted = false;
  let fcmFinished = false;

  require.cache[fcmPath] = {
    id: fcmPath,
    filename: fcmPath,
    loaded: true,
    exports: {
      sendStealthNotification: async () => {
        fcmStarted = true;
        await new Promise((r) => setTimeout(r, 400));
        fcmFinished = true;
        return true;
      },
    },
  };

  require.cache[modelsPath] = {
    id: modelsPath,
    filename: modelsPath,
    loaded: true,
    exports: {
      PrivateChat: {
        findById: async () => ({
          _id: chatId,
          participants: [userA, userB],
          unreadCounts: new Map(),
          selfDestructTimer: 0,
          save: async () => {},
        }),
        // sendMessage now updates conversation metadata with a single atomic
        // updateOne instead of a read-modify-write document save.
        updateOne: async () => ({ acknowledged: true, modifiedCount: 1 }),
      },
      Message: {
        create: async (doc) => ({
          ...doc,
          _id: '507f1f77bcf86cd799439099',
          populate: async () => doc,
        }),
      },
      User: {
        findById: () => ({
          select: async () => ({ _id: userB, fcmToken: 'fake_fcm_token' }),
        }),
        // Push recipients are loaded with a single User.find().select().
        find: () => ({
          select: async () => [{ _id: userB, fcmToken: 'fake_fcm_token' }],
        }),
      },
    },
  };

  const chatController = require('../controllers/chatController');

  const waitUntilPromises = [];
  let statusCode = null;
  let jsonBody = null;

  const req = {
    user: { userId: userA, username: 'alice' },
    body: { chatId, text: 'fast send' },
    waitUntil: (p) => waitUntilPromises.push(p),
  };
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(body) {
      jsonBody = body;
      return this;
    },
  };

  const t0 = Date.now();
  await chatController.sendMessage(req, res);
  const elapsed = Date.now() - t0;

  assert.strictEqual(statusCode, 201);
  assert.strictEqual(jsonBody.success, true);
  assert(elapsed < 150, `sendMessage blocked on FCM (${elapsed}ms)`);
  assert.strictEqual(
    waitUntilPromises.length,
    2,
    'fanout + FCM tasks should be passed to waitUntil'
  );
  assert.strictEqual(fcmFinished, false, 'HTTP 201 should return before slow FCM finishes');

  await Promise.all(waitUntilPromises);
  assert.strictEqual(fcmStarted, true);
  assert.strictEqual(fcmFinished, true);
  console.log(`PASS  sendMessage returned 201 in ${elapsed}ms without blocking on FCM`);
}

async function testExpressCompatWaitUntil() {
  const { handler } = require('../api/express-compat');
  let called = false;
  const wrapped = handler(async (req, res) => {
    assert.strictEqual(typeof req.waitUntil, 'function');
    req.waitUntil(Promise.resolve('ok'));
    called = true;
    res.status(200).json({ ok: true });
  });

  const fakeCtx = {
    req: {
      url: 'https://example.test/api/test',
      method: 'GET',
      raw: { headers: new Headers() },
      param: () => ({}),
    },
    get: () => null,
    json: (obj, status) => ({ obj, status }),
    executionCtx: {
      waitUntil: () => {},
    },
  };

  const out = await wrapped(fakeCtx);
  assert.strictEqual(called, true);
  assert.strictEqual(out.status, 200);
  console.log('PASS  express-compat exposes req.waitUntil safely');
}

(async () => {
  await testSseInstantPushAndCleanup();
  await testNonBlockingFcmInSendMessage();
  await testExpressCompatWaitUntil();
  console.log('\nAll instant delivery tests passed!');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
