/**
 * Stub-only unit tests (NO database, NO network) for the query-overlap and
 * bot-ensure caching optimisations:
 *
 *   1. sendMessage starts the idempotency lookup together with the recipient
 *      privacy lookup (they used to run back to back).
 *   2. getMessages loads the chat and the expired-message list in one round
 *      trip, and runs read-marking / pinned message / presence concurrently —
 *      without ever purging for a non-participant.
 *   3. botService.ensureBotForUserCached only provisions once per TTL and
 *      forgetBotEnsured() makes the next call provision again.
 *
 * Run: node test/chat_query_overlap_test.js
 */
const assert = require('assert');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freshControllers(models) {
  const modelsPath = require.resolve('../models');
  const fcmPath = require.resolve('../services/fcmService');
  for (const m of [
    '../controllers/chatController',
    '../services/botService',
    '../services/autoReplyService',
    '../services/aiReplyService',
    '../services/groupService',
    '../services/privacyService',
    '../services/presenceService',
    '../services/fanoutService',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {}
  }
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
    exports: models,
  };
}

function fakeRes() {
  return {
    code: null,
    body: null,
    status(c) {
      this.code = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

const chatId = '507f1f77bcf86cd799439011';
const userA = '507f1f77bcf86cd799439012';
const userB = '507f1f77bcf86cd799439013';

async function testSendMessageOverlap() {
  const log = [];
  const timed = (name, value, ms = 25) => {
    log.push(`${name}:start`);
    return sleep(ms).then(() => {
      log.push(`${name}:end`);
      return value;
    });
  };

  freshControllers({
    PrivateChat: {
      findById: async () => ({
        _id: chatId,
        participants: [userA, userB],
        unreadCounts: new Map(),
        selfDestructTimer: 0,
      }),
      updateOne: async () => ({}),
    },
    Message: {
      findOne: () => ({ populate: () => timed('dedupe', null) }),
      create: async (doc) => {
        const created = { ...doc, _id: 'srv_1', populate: async () => created };
        return created;
      },
    },
    User: {
      findById: () => ({ select: () => timed('recipient', null) }),
      find: () => ({ select: async () => [] }),
    },
  });

  const chatController = require('../controllers/chatController');
  const res = fakeRes();
  await chatController.sendMessage(
    {
      user: { userId: userA, username: 'alice' },
      body: { chatId, text: 'hello', clientMessageId: 'cmsg_1' },
    },
    res
  );

  assert.strictEqual(res.code, 201, JSON.stringify(res.body));
  const firstEnd = Math.min(
    log.indexOf('dedupe:end'),
    log.indexOf('recipient:end')
  );
  assert(log.indexOf('dedupe:start') !== -1 && log.indexOf('recipient:start') !== -1);
  assert(
    log.indexOf('dedupe:start') < firstEnd && log.indexOf('recipient:start') < firstEnd,
    `lookups were serial: ${log.join(' > ')}`
  );
  console.log('PASS  sendMessage overlaps idempotency + recipient privacy lookups');
}

async function testSendMessageDedupeStillWorks() {
  let creates = 0;
  const stored = new Map();
  freshControllers({
    PrivateChat: {
      findById: async () => ({
        _id: chatId,
        participants: [userA, userB],
        unreadCounts: new Map(),
        selfDestructTimer: 0,
      }),
      updateOne: async () => ({}),
    },
    Message: {
      findOne: ({ clientMessageId }) => ({
        populate: async () => stored.get(clientMessageId) || null,
      }),
      create: async (doc) => {
        creates++;
        const created = { ...doc, _id: 'srv_1', populate: async () => created };
        stored.set(doc.clientMessageId, created);
        return created;
      },
    },
    User: {
      findById: () => ({ select: async () => null }),
      find: () => ({ select: async () => [] }),
    },
  });
  const chatController = require('../controllers/chatController');
  const send = async () => {
    const res = fakeRes();
    await chatController.sendMessage(
      {
        user: { userId: userA, username: 'alice' },
        body: { chatId, text: 'retry safe', clientMessageId: 'cmsg_9' },
      },
      res
    );
    return res;
  };
  const first = await send();
  const second = await send();
  assert.strictEqual(first.code, 201);
  assert.strictEqual(second.code, 201);
  assert.strictEqual(second.body.deduplicated, true);
  assert.strictEqual(creates, 1, 'a retry must not create a second message');
  console.log('PASS  sendMessage idempotency still de-duplicates retries');
}

function getMessagesModels(log, { participants, expired = [], unread = true }) {
  const timed = (name, value, ms = 25) => {
    log.push(`${name}:start`);
    return sleep(ms).then(() => {
      log.push(`${name}:end`);
      return value;
    });
  };
  const messages = [
    {
      _id: 'm1',
      chatId,
      senderId: userB,
      text: 'hi',
      isRead: !unread,
      timestamp: new Date('2026-12-03T11:00:00.000Z'),
    },
  ];
  return {
    PrivateChat: {
      findById: () =>
        timed('chat', {
          _id: chatId,
          participants,
          pinnedMessage: 'pin1',
          unreadCounts: new Map([[userA, 3]]),
          selfDestructTimer: 0,
          isGroup: false,
          save: async () => {},
        }),
    },
    Message: {
      deleteMany: async () => {
        log.push('purge:deleteMany');
        return { deletedCount: expired.length };
      },
      find: (q) => {
        if (q && q.expiresAt) {
          return {
            select: () => ({ lean: () => timed('expired', expired) }),
          };
        }
        return {
          populate: () => ({
            sort: () => ({ limit: () => ({ lean: async () => messages }) }),
          }),
        };
      },
      updateMany: () => timed('markRead', {}),
      findById: () => ({ populate: () => timed('pinned', { _id: 'pin1', text: 'pinned' }) }),
    },
    User: {
      findById: () => ({
        select: () => ({
          lean: () =>
            timed('presence', {
              lastActiveDate: new Date(),
              isOnline: true,
              onlineUntil: new Date(Date.now() + 60000),
            }),
        }),
      }),
    },
  };
}

async function testGetMessagesOverlap() {
  const log = [];
  freshControllers(getMessagesModels(log, { participants: [userA, userB] }));
  const chatController = require('../controllers/chatController');
  const res = fakeRes();
  await chatController.getMessages(
    { user: { userId: userA }, params: { chatId }, query: {} },
    res
  );

  assert.strictEqual(res.code, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.messages.length, 1);
  assert.strictEqual(res.body.pinnedMessage.text, 'pinned');
  assert(res.body.contactPresence, 'presence payload still returned');

  const firstEndOf = (names) =>
    Math.min(...names.map((n) => log.indexOf(`${n}:end`)));
  assert(
    log.indexOf('chat:start') < firstEndOf(['chat', 'expired']) &&
      log.indexOf('expired:start') < firstEndOf(['chat', 'expired']),
    `chat + expired lookup were serial: ${log.join(' > ')}`
  );
  const tail = ['markRead', 'pinned', 'presence'];
  assert(
    tail.every((n) => log.indexOf(`${n}:start`) < firstEndOf(tail)),
    `trailing lookups were serial: ${log.join(' > ')}`
  );
  console.log('PASS  getMessages overlaps chat/expired lookups and the trailing queries');
}

async function testGetMessagesNeverPurgesForStrangers() {
  const log = [];
  freshControllers(
    getMessagesModels(log, {
      participants: [userB, '507f1f77bcf86cd799439099'], // caller is NOT in it
      expired: [{ imageMediaId: null, fileMediaId: null }],
    })
  );
  const chatController = require('../controllers/chatController');
  const res = fakeRes();
  await chatController.getMessages(
    { user: { userId: userA }, params: { chatId }, query: {} },
    res
  );
  assert.strictEqual(res.code, 403);
  assert(!log.includes('purge:deleteMany'), 'must not delete on behalf of a stranger');
  assert(!log.includes('markRead:start'), 'must not mark anything read for a stranger');
  console.log('PASS  getMessages: non-participant gets 403, no purge, no read-marking');
}

async function testBotEnsureCache() {
  let ownerLookups = 0;
  freshControllers({
    User: {
      findById: () => ({
        select: async () => {
          ownerLookups++;
          return { _id: userA, username: 'alice', isBot: false };
        },
      }),
      findOne: async () => ({ _id: 'bot1', username: 'thor_alice' }),
    },
    PrivateChat: {
      findOne: async () => ({ _id: 'botchat', participants: [userA, 'bot1'] }),
    },
    Message: {},
  });
  const botService = require('../services/botService');

  await botService.ensureBotForUserCached(userA);
  await botService.ensureBotForUserCached(userA);
  await botService.ensureBotForUserCached(userA);
  assert.strictEqual(ownerLookups, 1, 'ensure must be remembered within the TTL');

  botService.forgetBotEnsured(userA);
  await botService.ensureBotForUserCached(userA);
  assert.strictEqual(ownerLookups, 2, 'forgetBotEnsured must force re-provisioning');

  await botService.ensureBotForUserCached(userB);
  assert.strictEqual(ownerLookups, 3, 'cache is per owner');
  console.log('PASS  bot ensure is cached per owner and invalidated by forgetBotEnsured');
}

(async () => {
  await testSendMessageOverlap();
  await testSendMessageDedupeStillWorks();
  await testGetMessagesOverlap();
  await testGetMessagesNeverPurgesForStrangers();
  await testBotEnsureCache();
  console.log('All query-overlap tests passed!');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
