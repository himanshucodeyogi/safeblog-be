/**
 * Blocking, muting, notification switches, two-step verification, PIN
 * recovery, account deletion and the panic-wipe clean-up.
 *
 * Needs a disposable MongoDB:
 *   MONGODB_URI=mongodb://127.0.0.1:27017/safeblog_test node test/account_features_test.js
 */
process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
delete process.env.ALLOW_INSECURE_GOOGLE_FALLBACK;

const assert = require('assert');
const http = require('http');

if (!/(127\.0\.0\.1|localhost)/.test(process.env.MONGODB_URI || '')) {
  console.error('Refusing to run: MONGODB_URI must point at a local, disposable database.');
  process.exit(1);
}

// Record pushes instead of sending them.
const fcmService = require('../services/fcmService');
const pushes = [];
fcmService.sendStealthNotification = async (token) => { pushes.push(token); return true; };
fcmService.sendCallNotification = async () => true;

// Answer Google's token check locally.
const realFetch = global.fetch;
let googleClaims = null;
global.fetch = async (url, options) => {
  if (String(url).startsWith('https://oauth2.googleapis.com/tokeninfo')) {
    return googleClaims
      ? { ok: true, json: async () => googleClaims }
      : { ok: false, json: async () => ({}) };
  }
  return realFetch(url, options);
};

const app = require('../api/index');
const models = require('../models');
const { User, PrivateChat, Message, ScheduledJob, MessageTemplate } = models;
const accountDeletion = require('../services/accountDeletionService');
const panicWipe = require('../services/panicWipeService');

const settle = () => new Promise((r) => setTimeout(r, 250));

async function main() {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { token, body } = {}) => {
    const res = await realFetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const passed = (name) => console.log(`  ✓ ${name}`);

  const ts = Date.now();
  const make = async (name) => {
    const email = `${name}_${ts}@safeblog.test`;
    const username = `${name}_${ts}`;
    const reg = await call('POST', '/api/auth/register', {
      body: { email, username, displayName: name, blogPin: '1111', safePin: '9999' },
    });
    assert.strictEqual(reg.status, 201, JSON.stringify(reg.data));
    const login = await call('POST', '/api/auth/verify-pin', {
      body: { identifier: username, pin: '9999', deviceId: `${name}-phone` },
    });
    assert.strictEqual(login.status, 200, JSON.stringify(login.data));
    await User.updateOne({ username }, { fcmToken: `fcm-${name}` });
    return { id: login.data.user.id, token: login.data.token, username, email, user: login.data.user };
  };

  const alice = await make('alice');
  const bob = await make('bob');

  // -- profile counters come back with sign-in
  for (const key of ['streakCount', 'followersCount', 'followingCount']) {
    assert.strictEqual(typeof alice.user[key], 'number', key);
  }
  passed('sign-in returns streak and follower counts');

  // -- unverified Google sign-in is refused
  const forged = await call('POST', '/api/auth/google', { body: { email: alice.email, pin: '9999' } });
  assert.strictEqual(forged.status, 400, JSON.stringify(forged.data));
  passed('Google sign-in without a verified token is refused');

  const chatRes = await call('POST', '/api/chat/conversations', { token: alice.token, body: { recipientId: bob.id } });
  const chatId = chatRes.data.conversation._id;
  const send = async (from, text) => {
    pushes.length = 0;
    const res = await call('POST', '/api/chat/messages', { token: from.token, body: { chatId, text } });
    await settle();
    return res;
  };
  const patch = (who, body) => call('PATCH', '/api/chat/privacy', { token: who.token, body });

  await send(alice, 'hi');
  assert.deepStrictEqual(pushes, ['fcm-bob']);
  passed('normal message pushes the recipient');

  // -- mute
  await call('PATCH', `/api/chat/conversations/${chatId}/mute`, { token: bob.token });
  const mutedSince = new Date().toISOString(); // skips the bot's welcome message
  assert.strictEqual((await send(alice, 'muted?')).status, 201);
  assert.deepStrictEqual(pushes, []);
  const polled = await call('GET', `/api/chat/poll?since=${encodeURIComponent(mutedSince)}`, { token: bob.token });
  assert.strictEqual(polled.data.hasNewMessages, false, JSON.stringify(polled.data));
  await call('PATCH', `/api/chat/conversations/${chatId}/mute`, { token: bob.token });
  passed('muted chat sends no push and no poll alert');

  // -- notification switches
  await patch(bob, { notifications: { enabled: false } });
  await send(alice, 'off?');
  assert.deepStrictEqual(pushes, []);
  await patch(bob, { notifications: { enabled: true, privateChats: false } });
  await send(alice, 'private off?');
  assert.deepStrictEqual(pushes, []);
  await patch(bob, { notifications: { privateChats: true } });
  await send(alice, 'on again');
  assert.deepStrictEqual(pushes, ['fcm-bob']);
  passed('notification switches are honoured by the server');

  // -- block
  await patch(bob, { block: [alice.id] });
  const blockedSend = await send(alice, 'let me in');
  assert.strictEqual(blockedSend.status, 403, JSON.stringify(blockedSend.data));
  assert.deepStrictEqual(pushes, []);
  const blockedCall = await call('POST', '/api/chat/calls', { token: alice.token, body: { calleeId: bob.id, chatId, type: 'voice' } });
  assert.strictEqual(blockedCall.status, 403, JSON.stringify(blockedCall.data));
  const group = await call('POST', '/api/chat/groups', { token: alice.token, body: { name: 'g', memberIds: [bob.id] } });
  assert.strictEqual(group.status, 201, JSON.stringify(group.data));
  const members = await PrivateChat.findById(group.data.group.id || group.data.group._id);
  assert.ok(!members.participants.map(String).includes(bob.id), 'blocked owner added blocker to a group');
  const broadcast = await call('POST', '/api/chat/broadcast', { token: alice.token, body: { chatIds: [chatId], payload: { messageType: 'text', text: 'blast' } } });
  assert.strictEqual(broadcast.data.sent, 0, JSON.stringify(broadcast.data));
  const listed = await call('GET', '/api/chat/privacy', { token: bob.token });
  assert.deepStrictEqual(listed.data.privacy.blocked.map((b) => b.userId), [alice.id]);
  // A later audience sync must not forget the block.
  await patch(bob, { privacy: { bio: { audience: 'everybody' } } });
  assert.strictEqual((await send(alice, 'still blocked')).status, 403);
  await patch(bob, { unblock: [alice.id] });
  assert.strictEqual((await send(alice, 'thanks')).status, 201);
  passed('block stops messages, calls, group adds and broadcasts; unblock restores');

  // -- auto-delete default for new chats
  const carol = await make('carol');
  await patch(carol, { defaultAutoDeleteSeconds: 86400 });
  const fresh = await call('POST', '/api/chat/conversations', { token: carol.token, body: { recipientId: bob.id } });
  assert.strictEqual(fresh.data.conversation.selfDestructTimer, 86400);
  passed('auto-delete applies to new chats');

  // -- panic wipe removes scheduled items and quick replies
  const tpl = await call('POST', '/api/chat/templates', { token: carol.token, body: { title: 't', body: 'x' } });
  assert.ok(tpl.status < 300, `template: ${JSON.stringify(tpl.data)}`);
  const job = await call('POST', '/api/chat/jobs', { token: carol.token, body: { targetType: 'contact', targetId: fresh.data.conversation._id, payload: { messageType: 'text', text: 'later' }, sendAt: new Date(Date.now() + 3600000).toISOString() } });
  assert.ok(job.status < 300, `job: ${JSON.stringify(job.data)}`);
  assert.strictEqual(await ScheduledJob.countDocuments({ userId: carol.id }), 1);
  assert.strictEqual(await MessageTemplate.countDocuments({ userId: carol.id }), 1);
  await panicWipe.wipeAccount(carol.id);
  assert.strictEqual(await ScheduledJob.countDocuments({ userId: carol.id }), 0);
  assert.strictEqual(await MessageTemplate.countDocuments({ userId: carol.id }), 0);
  passed('panic wipe erases scheduled messages and quick replies');

  // -- two-step verification
  const turnOn = await call('PUT', '/api/chat/two-step', { token: alice.token, body: { currentPin: '9999', password: 'open sesame', deviceId: 'alice-phone' } });
  assert.strictEqual(turnOn.status, 200, JSON.stringify(turnOn.data));
  const signIn = (who, extra) => call('POST', '/api/auth/verify-pin', { body: { identifier: who.username, pin: '9999', ...extra } });
  assert.strictEqual((await signIn(alice, { deviceId: 'alice-phone' })).status, 200);
  // A Blog PIN sign-in must not make a new device trusted.
  await call('POST', '/api/auth/verify-pin', { body: { identifier: alice.username, pin: '1111', deviceId: 'thief' } });
  assert.strictEqual((await signIn(alice, { deviceId: 'thief' })).data.code, 'TWO_STEP_REQUIRED');
  assert.strictEqual((await signIn(alice, { deviceId: 'thief', twoStepPassword: 'nope' })).data.code, 'TWO_STEP_INVALID');
  assert.strictEqual((await signIn(alice, { deviceId: 'tablet', twoStepPassword: 'open sesame' })).status, 200);
  assert.strictEqual((await signIn(alice, { deviceId: 'tablet' })).status, 200);
  passed('two-step asks only new devices, and a Blog PIN does not bypass it');

  // -- PIN recovery
  const recover = () => call('POST', '/api/auth/recover', { body: { idToken: 'token', blogPin: '2222', safePin: '3333' } });
  googleClaims = { aud: 'someone-else', email: alice.email, email_verified: 'true' };
  assert.strictEqual((await recover()).status, 401);
  googleClaims = { aud: process.env.GOOGLE_CLIENT_ID, email: alice.email, email_verified: 'true' };
  assert.strictEqual((await recover()).status, 200);
  const early = await call('POST', '/api/auth/verify-pin', { body: { identifier: alice.username, pin: '3333', deviceId: 'x' } });
  assert.strictEqual(early.data.code, 'PIN_RESET_PENDING', JSON.stringify(early.data));
  assert.strictEqual((await signIn(alice, { deviceId: 'alice-phone' })).status, 200);
  const cancelled = await call('POST', '/api/auth/verify-pin', { body: { identifier: alice.username, pin: '3333', deviceId: 'x' } });
  assert.strictEqual(cancelled.status, 401, 'signing in with the old PIN cancels the reset');
  passed('recovery needs a Google token for this app, waits, and is cancelled by a normal sign-in');

  assert.strictEqual((await recover()).status, 200);
  await User.updateOne({ _id: alice.id }, { 'pendingPinReset.effectiveAt': new Date(Date.now() - 1000) });
  const applied = await call('POST', '/api/auth/verify-pin', { body: { identifier: alice.username, pin: '3333', deviceId: 'x' } });
  assert.strictEqual(applied.status, 200, JSON.stringify(applied.data));
  assert.strictEqual(applied.data.mode, 'SECRET');
  assert.strictEqual((await signIn(alice, { deviceId: 'alice-phone' })).status, 401, 'old PIN stops working');
  passed('after the wait the new PINs work and the two-step password is cleared');

  // -- delete account if away
  const dave = await make('dave');
  const longAgo = new Date(Date.now() - 400 * 86400000);
  await User.updateOne({ _id: dave.id }, { lastAppActiveAt: longAgo });
  await accountDeletion.deleteDueAccounts();
  assert.ok(await User.findById(dave.id), 'an account that never chose a period must stay');
  await patch(dave, { deleteAfterMonths: 1 });
  await accountDeletion.deleteDueAccounts();
  assert.ok(await User.findById(dave.id), 'choosing a period must restart the countdown');
  await call('POST', '/api/chat/conversations', { token: dave.token, body: { recipientId: bob.id } });
  await User.updateOne({ _id: dave.id }, { lastAppActiveAt: longAgo });
  assert.strictEqual(await accountDeletion.deleteDueAccounts(), 1);
  assert.strictEqual(await User.findById(dave.id), null);
  assert.strictEqual(await User.countDocuments({ botOwner: dave.id }), 0);
  assert.strictEqual(await PrivateChat.countDocuments({ participants: dave.id }), 0);
  assert.ok(await User.findById(bob.id), 'other accounts are untouched');
  passed('account is deleted only after its owner chose a period and stayed away');

  // -- attached audio is stored as media, not inline
  const audio = `data:audio/mp4;base64,${Buffer.from('not really audio').toString('base64')}`;
  const music = await call('PUT', '/api/auth/profile', { token: bob.token, body: { savedMusic: [{ title: 'song', url: audio }] } });
  assert.strictEqual(music.status, 200, JSON.stringify(music.data));
  assert.match(music.data.user.savedMusic[0].url, /\/api\/media\/[a-f0-9]{24}/);
  const bad = await call('PUT', '/api/auth/profile', { token: bob.token, body: { savedMusic: [{ title: 'x', url: 'data:text/html;base64,PGI+' }] } });
  assert.strictEqual(bad.status, 400);
  passed('saved music accepts audio files only');

  const erin = await make('erin');
  const erinChat = await call('POST', '/api/chat/conversations', { token: erin.token, body: { recipientId: bob.id } });
  const voiceJob = await call('POST', '/api/chat/jobs', { token: erin.token, body: { targetType: 'contact', targetId: erinChat.data.conversation._id, payload: { messageType: 'voice', mediaUrl: audio, voiceDuration: 3 }, sendAt: new Date(Date.now() + 3600000).toISOString() } });
  assert.ok(voiceJob.status < 300, JSON.stringify(voiceJob.data));
  const stored = await ScheduledJob.findOne({ userId: erin.id });
  assert.match(stored.payload.mediaUrl, /\/api\/media\/[a-f0-9]{24}/);
  passed('a scheduled voice message keeps its recording');

  // -- version info from the environment
  process.env.APP_LATEST_VERSION = '9.9.9';
  process.env.APP_DOWNLOAD_URL = 'https://example.test/app.apk';
  const version = await call('GET', '/api/app/version');
  assert.strictEqual(version.data.latestVersion, '9.9.9');
  assert.strictEqual(version.data.downloadUrl, 'https://example.test/app.apk');
  passed('update check reads the release from the environment');

  console.log('\nAll account feature tests passed.');
  server.close();
  await require('mongoose').disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Account feature tests failed:', err);
  process.exit(1);
});
