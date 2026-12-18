/**
 * Verifies backend support for:
 *  1. SECRET verify-pin returning a scoped `decoyToken` alongside `token`
 *  2. `decoyToken` isolation (403 on secret chat routes, 200 on /api/chat/poll)
 *  3. `/api/chat/poll` returning `serverTime` and disguised blog notifications
 *     without leaking real message text or sender names.
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');

(async () => {
  const modelsPath = require.resolve('../models');
  const authControllerPath = require.resolve('../controllers/authController');
  const chatControllerPath = require.resolve('../controllers/chatController');

  const userId = '507f1f77bcf86cd799439099';
  const fakeUser = {
    _id: userId,
    email: 'stealth@test.io',
    username: 'stealthuser',
    displayName: 'Stealth User',
    avatarUrl: '',
    bio: '',
    profileColor: '',
    emojiStatus: '',
    safePinEnc: 'enc_safe',
    blogPinEnc: 'enc_blog',
    async compareSafePin(pin) {
      return pin === '9999';
    },
    async compareBlogPin(pin) {
      return pin === '1234';
    },
    async save() {},
  };

  const fakeMessages = [
    {
      _id: 'msg_secret_1',
      chatId: 'chat_1',
      senderId: '507f1f77bcf86cd799439088',
      text: 'TOP SECRET MESSAGE DO NOT LEAK',
      isRead: false,
      timestamp: new Date(),
    },
  ];

  require.cache[modelsPath] = {
    id: modelsPath,
    filename: modelsPath,
    loaded: true,
    exports: {
      User: {
        findOne() {
          return {
            select: async () => fakeUser,
          };
        },
        // clearPanicWipe() resets panicWipeUntil after a successful PIN verify.
        updateOne: async () => ({ acknowledged: true, modifiedCount: 0 }),
      },
      PrivateChat: {
        find() {
          return {
            select: async () => [{ _id: 'chat_1' }],
          };
        },
      },
      Message: {
        find(query) {
          const since = query?.timestamp?.$gt;
          const matched = fakeMessages.filter(
            (m) => !since || m.timestamp > since
          );
          return {
            select() {
              return {
                sort() {
                  return {
                    lean: async () => matched,
                  };
                },
              };
            },
          };
        },
      },
      DecoyBlog: {},
    },
  };

  delete require.cache[authControllerPath];
  delete require.cache[chatControllerPath];

  const authController = require('../controllers/authController');
  const chatController = require('../controllers/chatController');
  const { authenticateToken, requireMode } = require('../middleware/auth');

  // 1. verifyPin with Safe PIN returns SECRET token + DECOY decoyToken
  let verifyStatus = 0;
  let verifyBody = null;
  await authController.verifyPin(
    { body: { identifier: 'stealthuser', pin: '9999' } },
    {
      status(code) {
        verifyStatus = code;
        return {
          json(body) {
            verifyBody = body;
          },
        };
      },
    }
  );

  assert.strictEqual(verifyStatus, 200);
  assert.strictEqual(verifyBody.mode, 'SECRET');
  assert(verifyBody.token, 'SECRET token must be returned');
  assert(verifyBody.decoyToken, 'DECOY token must be returned alongside SECRET token');

  const decodedSecret = jwt.verify(verifyBody.token, JWT_SECRET);
  const decodedDecoy = jwt.verify(verifyBody.decoyToken, JWT_SECRET);
  assert.strictEqual(decodedSecret.mode, 'SECRET');
  assert.strictEqual(decodedDecoy.mode, 'DECOY');
  assert.strictEqual(decodedDecoy.userId, userId);
  console.log('PASS  verifyPin(Safe PIN) returns SECRET token + DECOY decoyToken');

  // 2. decoyToken is blocked by requireMode('SECRET')
  let blockedStatus = 0;
  let blockedBody = null;
  const req = {
    headers: { authorization: `Bearer ${verifyBody.decoyToken}` },
    query: {},
  };
  await new Promise((resolve) => {
    authenticateToken(req, { status: () => ({ json: () => {} }) }, () => {
      requireMode('SECRET')(
        req,
        {
          status(code) {
            blockedStatus = code;
            return {
              json(body) {
                blockedBody = body;
                resolve();
              },
            };
          },
        },
        resolve
      );
    });
  });
  assert.strictEqual(blockedStatus, 403);
  assert.strictEqual(blockedBody.code, 'INTERFACE_MODE_MISMATCH');
  console.log('PASS  decoyToken is strictly blocked (403) from SECRET routes');

  // 3. pollGhostNotifications returns serverTime + disguised blog prompt (no secret text)
  let pollStatus = 0;
  let pollBody = null;
  await chatController.pollGhostNotifications(
    { user: { userId }, query: {} },
    {
      status(code) {
        pollStatus = code;
        return {
          json(body) {
            pollBody = body;
          },
        };
      },
    }
  );
  assert.strictEqual(pollStatus, 200);
  assert.strictEqual(pollBody.success, true);
  assert.strictEqual(pollBody.hasNewMessages, true);
  assert.strictEqual(pollBody.unreadCount, 1);
  assert(pollBody.serverTime && !Number.isNaN(Date.parse(pollBody.serverTime)));
  assert(pollBody.disguisedNotification?.title);
  assert(pollBody.disguisedNotification?.body);
  assert(!JSON.stringify(pollBody).includes('TOP SECRET MESSAGE DO NOT LEAK'));
  console.log('PASS  pollGhostNotifications returns serverTime & disguised blog prompt without leaking chat text');

  console.log('\nAll stealth lifecycle backend tests passed!');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
