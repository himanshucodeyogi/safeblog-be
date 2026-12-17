/**
 * Unit tests for:
 *   1. chatController.syncDelta (delta messages, conversations, tombstones, BACKEND_NODES)
 *   2. chatController.sendMessage clientMessageId idempotency (multi-server failover safety)
 *   3. fcmService.sendStealthNotification Data-Only FCM payload (wakes background handler)
 */
const assert = require('assert');

async function testSyncDelta() {
  const modelsPath = require.resolve('../models');
  const fcmPath = require.resolve('../services/fcmService');
  const controllerPath = require.resolve('../controllers/chatController');

  delete require.cache[controllerPath];
  process.env.BACKEND_NODES = 'https://w1.workers.dev, https://w2.workers.dev/';

  const userA = '507f1f77bcf86cd799439012';
  const userB = '507f1f77bcf86cd799439013';
  const chatId = '507f1f77bcf86cd799439011';

  let deletedExpiredCalled = false;
  let capturedMsgQuery = null;

  require.cache[fcmPath] = {
    id: fcmPath,
    filename: fcmPath,
    loaded: true,
    exports: {
      sendStealthNotification: async () => true,
      getRandomGhostPrompt: () => ({ title: 'T', body: 'B' }),
    },
  };

  require.cache[modelsPath] = {
    id: modelsPath,
    filename: modelsPath,
    loaded: true,
    exports: {
      PrivateChat: {
        find: () => ({
          populate: () => ({
            populate: () => ({
              sort: () => ({
                lean: async () => [
                  {
                    _id: chatId,
                    participants: [
                      { _id: userA, username: 'alice', displayName: 'Alice' },
                      { _id: userB, username: 'bob', displayName: 'Bob' },
                    ],
                    lastMessage: { _id: 'm2', text: 'hi', isRead: false },
                    lastMessageAt: new Date('2026-12-03T11:00:00.000Z'),
                    lastMessagePreview: 'hi',
                    lastMessageSender: userB,
                    unreadCounts: { [userA]: 1 },
                    // Per-viewer clear tombstone (delete-for-me). Only this
                    // viewer's delta sync should report a cleared chat.
                    clearedFor: [
                      {
                        userId: userA,
                        at: new Date('2026-12-03T10:30:00.000Z'),
                      },
                      {
                        userId: userB,
                        at: new Date('2026-12-03T09:15:00.000Z'),
                      },
                    ],
                    deletedMessages: [
                      { messageId: 'm_del_1', deletedAt: new Date('2026-12-03T10:45:00.000Z') },
                    ],
                  },
                ],
              }),
            }),
          }),
        }),
      },
      Message: {
        deleteMany: async () => {
          deletedExpiredCalled = true;
          return { deletedCount: 0 };
        },
        find: (q) => {
          capturedMsgQuery = q;
          return {
            // Expired self-destruct purge: Message.find(...).select(...).lean()
            // One expired row so the purge/delete path actually runs.
            select: () => ({
              lean: async () => [{ imageMediaId: null, fileMediaId: null }],
            }),
            populate: () => ({
              sort: () => ({
                limit: () => ({
                  lean: async () => [
                    {
                      _id: 'm2',
                      chatId,
                      senderId: userB,
                      text: 'hi',
                      timestamp: new Date('2026-12-03T11:00:00.000Z'),
                    },
                  ],
                }),
              }),
            }),
          };
        },
      },
      User: {},
    },
  };

  const chatController = require('../controllers/chatController');
  let statusCode = null;
  let body = null;

  await chatController.syncDelta(
    {
      user: { userId: userA },
      query: { since: '2026-12-03T10:00:00.000Z' },
    },
    {
      status(c) {
        statusCode = c;
        return this;
      },
      json(b) {
        body = b;
        return this;
      },
    }
  );

  assert.strictEqual(statusCode, 200);
  assert.strictEqual(body.success, true);
  assert.strictEqual(deletedExpiredCalled, true);
  assert(capturedMsgQuery && Array.isArray(capturedMsgQuery.$or));
  assert.strictEqual(body.conversations.length, 1);
  assert.strictEqual(body.messages.length, 1);
  assert.strictEqual(body.clearedChats.length, 1);
  assert.strictEqual(body.deletedMessages.length, 1);
  assert.strictEqual(body.deletedMessages[0].messageId, 'm_del_1');
  assert.deepStrictEqual(body.nodes, ['https://w1.workers.dev', 'https://w2.workers.dev']);
  delete process.env.BACKEND_NODES;
  console.log('PASS  syncDelta returns delta messages, tombstones, conversations, and nodes');
}

async function testSendMessageIdempotency() {
  const modelsPath = require.resolve('../models');
  const fcmPath = require.resolve('../services/fcmService');
  const controllerPath = require.resolve('../controllers/chatController');

  delete require.cache[controllerPath];

  const chatId = '507f1f77bcf86cd799439011';
  const userA = '507f1f77bcf86cd799439012';
  const userB = '507f1f77bcf86cd799439013';

  let createCalls = 0;
  const storedByClientId = new Map();

  require.cache[fcmPath] = {
    id: fcmPath,
    filename: fcmPath,
    loaded: true,
    exports: { sendStealthNotification: async () => true },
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
        // The send path updates the conversation with one atomic updateOne.
        updateOne: async () => ({ matchedCount: 1, modifiedCount: 1 }),
      },
      Message: {
        findOne: ({ clientMessageId }) => ({
          populate: async () => storedByClientId.get(clientMessageId) || null,
        }),
        create: async (doc) => {
          createCalls++;
          const created = {
            ...doc,
            _id: 'srv_msg_1',
            populate: async () => created,
          };
          if (doc.clientMessageId) {
            storedByClientId.set(doc.clientMessageId, created);
          }
          return created;
        },
      },
      User: {
        findById: () => ({ select: async () => null }),
      },
    },
  };

  const chatController = require('../controllers/chatController');
  const runSend = async () => {
    let status = null;
    let json = null;
    await chatController.sendMessage(
      {
        user: { userId: userA, username: 'alice' },
        body: { chatId, text: 'retry safe', clientMessageId: 'cmsg_123' },
      },
      {
        status(c) {
          status = c;
          return this;
        },
        json(b) {
          json = b;
          return this;
        },
      }
    );
    return { status, json };
  };

  const first = await runSend();
  const second = await runSend();

  assert.strictEqual(first.status, 201);
  assert.strictEqual(second.status, 201);
  assert.strictEqual(second.json.deduplicated, true);
  assert.strictEqual(createCalls, 1, 'duplicate retry must not create a second message');
  console.log('PASS  sendMessage clientMessageId prevents duplicate messages on failover retry');
}

async function testDataOnlyFcmPayload() {
  const fcmPath = require.resolve('../services/fcmService');
  const fcmHttpPath = require.resolve('../services/fcm-http');
  const fbAccountPath = require.resolve('../services/firebase-account');

  delete require.cache[fcmPath];

  let sentPayload = null;
  const origNavigator = global.navigator;
  Object.defineProperty(global, 'navigator', {
    value: { userAgent: 'Cloudflare-Workers' },
    configurable: true,
  });

  require.cache[fbAccountPath] = {
    id: fbAccountPath,
    filename: fbAccountPath,
    loaded: true,
    exports: {
      BUILTIN_SERVICE_ACCOUNT_B64: '',
      loadServiceAccount: () => ({ project_id: 'test-proj' }),
    },
  };
  require.cache[fcmHttpPath] = {
    id: fcmHttpPath,
    filename: fcmHttpPath,
    loaded: true,
    exports: {
      sendMessage: async (_sa, msg) => {
        sentPayload = msg;
        return { name: 'projects/test/messages/1' };
      },
    },
  };

  const fcmService = require('../services/fcmService');
  const ok = await fcmService.sendStealthNotification('fcm_tok_1', {
    chatId: 'chat_99',
    messageId: 'msg_99',
    senderName: 'alice',
  });

  if (origNavigator !== undefined) {
    Object.defineProperty(global, 'navigator', { value: origNavigator, configurable: true });
  }

  assert.strictEqual(ok, true);
  assert.strictEqual(sentPayload.notification, undefined, 'must be data-only (no notification block)');
  assert.strictEqual(sentPayload.android.priority, 'high');
  assert.strictEqual(sentPayload.android.notification, undefined);
  assert.strictEqual(sentPayload.data.type, 'stealth_message');
  assert.strictEqual(sentPayload.data.chatId, 'chat_99');
  assert.strictEqual(sentPayload.data.messageId, 'msg_99');
  assert(sentPayload.data.title && sentPayload.data.body);
  console.log('PASS  sendStealthNotification emits high-priority Data-Only FCM payload');
}

(async () => {
  await testSyncDelta();
  await testSendMessageIdempotency();
  await testDataOnlyFcmPayload();
  console.log('\nAll sync & idempotency tests passed!');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
