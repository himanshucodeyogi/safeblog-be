/**
 * Server-side privacy enforcement tests.
 *
 * Proves the audiences chosen in Privacy & Security ("Who can see …") are
 * actually enforced for OTHER users, not merely stored:
 *   - Profile photo / bio hidden from other people (search + profile).
 *   - Last seen / online hidden from other people (getMessages presence).
 *   - "Who can send me messages" blocks an incoming message (403).
 *   - "Who can send me voice messages" blocks an incoming voice note (403).
 *   - Always-share exceptions override a restrictive audience.
 *   - "Who can invite me" keeps a person out of a group.
 *
 * Run with: node test/privacy_enforcement_test.js
 */
const http = require('http');
const app = require('../api/index');
const { User } = require('../models');

async function runTests() {
  console.log('====================================================');
  console.log('   Server-Side Privacy Enforcement Test Suite        ');
  console.log('====================================================\n');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const fetchJson = async (path, options = {}) => {
    const { headers = {}, ...restOptions } = options;
    const res = await fetch(`${baseUrl}${path}`, {
      ...restOptions,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  const auth = (token) => ({ Authorization: `Bearer ${token}` });

  const assert = (cond, message) => {
    if (!cond) throw new Error(message);
  };

  const patch = (token, privacy) =>
    fetchJson('/api/chat/privacy', {
      method: 'PATCH',
      headers: auth(token),
      body: JSON.stringify({ privacy }),
    });

  const ts = Date.now();
  const regA = await fetchJson('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: `priv_alice_${ts}@safeblog.test`,
      username: `priv_alice_${ts}`,
      displayName: 'Alice Private',
      bio: 'the real bio',
      blogPin: '1234',
      safePin: '9999',
    }),
  });
  const regB = await fetchJson('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: `priv_bob_${ts}@safeblog.test`,
      username: `priv_bob_${ts}`,
      displayName: 'Bob Viewer',
      bio: 'viewer bio',
      blogPin: '4321',
      safePin: '8888',
    }),
  });
  assert(regA.status === 201 && regB.status === 201, 'registration failed');
  const userA = regA.data.user;
  const userB = regB.data.user;

  const loginA = await fetchJson('/api/auth/verify-pin', {
    method: 'POST',
    body: JSON.stringify({ identifier: userA.username, pin: '9999' }),
  });
  const loginB = await fetchJson('/api/auth/verify-pin', {
    method: 'POST',
    body: JSON.stringify({ identifier: userB.username, pin: '8888' }),
  });
  const tokenA = loginA.data.token;
  const tokenB = loginB.data.token;
  assert(tokenA && tokenB, 'could not obtain SECRET tokens');

  // Give A a real photo + a fresh last-seen timestamp so hiding is observable.
  await User.findByIdAndUpdate(userA.id, {
    avatarUrl: 'https://cdn.safeblog.test/alice.png',
    bio: 'the real bio',
    isOnline: false,
    lastActiveDate: new Date(),
    presenceUpdatedAt: new Date(),
  });

  // ---------------------------------------------------------------- baseline
  console.log('[Test 1] Baseline (default everybody)…');
  let search = await fetchJson(
    `/api/chat/users/search?q=${userA.username}`,
    { headers: auth(tokenB) }
  );
  let foundA = search.data.users.find((u) => String(u._id) === String(userA.id));
  assert(foundA, 'search did not return A');
  assert(
    foundA.avatarUrl === 'https://cdn.safeblog.test/alice.png',
    'default audience should expose the avatar'
  );
  console.log('✓ Default audience exposes profile photo\n');

  // ------------------------------------------------------ profile photo + bio
  console.log('[Test 2] Profile photo + bio set to Nobody…');
  let res = await patch(tokenA, {
    profilePhoto: { audience: 'nobody', alwaysShare: [], neverShare: [] },
    bio: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  assert(res.status === 200, 'privacy patch failed');

  search = await fetchJson(`/api/chat/users/search?q=${userA.username}`, {
    headers: auth(tokenB),
  });
  foundA = search.data.users.find((u) => String(u._id) === String(userA.id));
  assert(foundA.avatarUrl === '', 'avatar leaked through search');
  assert(foundA.photoHidden === true, 'photoHidden flag missing');

  const profileRes = await fetchJson(`/api/blogs/profile?userId=${userA.id}`, {
    headers: auth(tokenB),
  });
  assert(profileRes.status === 200, 'profile fetch failed');
  assert(profileRes.data.profile.avatarUrl === '', 'avatar leaked through profile');
  assert(profileRes.data.profile.bio === '', 'bio leaked through profile');
  assert(profileRes.data.profile.photoHidden === true, 'profile.photoHidden missing');
  console.log('✓ Photo and bio hidden from another user\n');

  // ----------------------------------------------------------------- last seen
  console.log('[Test 3] Last seen set to Nobody…');
  // B opens the 1:1 chat with A so presence is serialized.
  const conv = await fetchJson('/api/chat/conversations', {
    method: 'POST',
    headers: auth(tokenB),
    body: JSON.stringify({ recipientId: userA.id }),
  });
  assert(conv.status === 200, 'conversation create failed');
  const chatId = conv.data.conversation._id;

  res = await patch(tokenA, {
    lastSeen: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  assert(res.status === 200, 'lastSeen patch failed');

  let msgs = await fetchJson(`/api/chat/conversations/${chatId}/messages`, {
    headers: auth(tokenB),
  });
  assert(msgs.status === 200, 'getMessages failed');
  assert(
    msgs.data.contactPresence && msgs.data.contactPresence.lastSeen === null,
    'last seen leaked'
  );
  assert(
    msgs.data.contactPresence.isOnline === false,
    'online status leaked'
  );
  assert(
    msgs.data.contactPresence.lastSeenHidden === true,
    'lastSeenHidden flag missing'
  );
  console.log('✓ Last seen / online hidden from another user\n');

  // ------------------------------------------------- ------ messages blocked
  console.log('[Test 4] Messages set to Nobody…');
  res = await patch(tokenA, {
    messages: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  assert(res.status === 200, 'messages patch failed');

  let send = await fetchJson('/api/chat/messages', {
    method: 'POST',
    headers: auth(tokenB),
    body: JSON.stringify({ chatId, text: 'hello from B' }),
  });
  assert(send.status === 403, `expected 403, got ${send.status}`);
  assert(send.data.code === 'MESSAGES_BLOCKED', 'wrong block code');

  // "Nobody" also hides the profile from discovery and prevents a brand-new
  // conversation from being created (which used to leave an empty ghost chat
  // in the recipient's list).
  search = await fetchJson(`/api/chat/users/search?q=${userA.username}`, {
    headers: auth(tokenB),
  });
  assert(
    !search.data.users.some((u) => String(u._id) === String(userA.id)),
    'A leaked into search while messages=nobody'
  );

  const regC = await fetchJson('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: `priv_carol_${ts}@safeblog.test`,
      username: `priv_carol_${ts}`,
      displayName: 'Carol New',
      blogPin: '1111',
      safePin: '7777',
    }),
  });
  assert(regC.status === 201, 'registration of C failed');
  const loginC = await fetchJson('/api/auth/verify-pin', {
    method: 'POST',
    body: JSON.stringify({ identifier: regC.data.user.username, pin: '7777' }),
  });
  const tokenC = loginC.data.token;
  const blockedConv = await fetchJson('/api/chat/conversations', {
    method: 'POST',
    headers: auth(tokenC),
    body: JSON.stringify({ recipientId: userA.id }),
  });
  assert(
    blockedConv.status === 403 && blockedConv.data.code === 'MESSAGES_BLOCKED',
    `new conversation should be blocked, got ${blockedConv.status}`
  );

  // The empty chat B opened before the block must not appear as a ghost row
  // in A's list.
  const listA = await fetchJson('/api/chat/conversations', {
    headers: auth(tokenA),
  });
  assert(
    !(listA.data.conversations || []).some((c) => String(c.id) === String(chatId)),
    'empty ghost chat leaked into the recipient list'
  );
  console.log('✓ Discovery hidden, new chats blocked, ghost chat hidden\n');

  // ------------------------------------------------- always-share overrides
  console.log('[Test 5] Always-share exception overrides Nobody…');
  res = await patch(tokenA, {
    messages: { audience: 'nobody', alwaysShare: [userB.id], neverShare: [] },
  });
  assert(res.status === 200, 'alwaysShare patch failed');
  send = await fetchJson('/api/chat/messages', {
    method: 'POST',
    headers: auth(tokenB),
    body: JSON.stringify({ chatId, text: 'allowed now' }),
  });
  assert(send.status === 201, `always-share should allow, got ${send.status}`);
  console.log('✓ Always-share exception allows the message\n');

  // ------------------------------------------------------------ voice notes
  console.log('[Test 6] Voice messages set to Nobody…');
  res = await patch(tokenA, {
    voiceMessages: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  assert(res.status === 200, 'voiceMessages patch failed');
  const voice = await fetchJson('/api/chat/messages', {
    method: 'POST',
    headers: auth(tokenB),
    body: JSON.stringify({ chatId, messageType: 'voice', voiceDuration: 4 }),
  });
  assert(voice.status === 403, `expected voice 403, got ${voice.status}`);
  assert(voice.data.code === 'VOICE_MESSAGES_BLOCKED', 'wrong voice code');
  console.log('✓ Incoming voice message blocked (403 VOICE_MESSAGES_BLOCKED)\n');

  // ---------------------------------------------------------------- invites
  console.log('[Test 7] Invites set to Nobody blocks group add…');
  res = await patch(tokenA, {
    invites: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  assert(res.status === 200, 'invites patch failed');

  const group = await fetchJson('/api/chat/groups', {
    method: 'POST',
    headers: auth(tokenB),
    body: JSON.stringify({ name: 'Privacy Test Group' }),
  });
  assert(group.status === 201, 'group create failed');
  const groupId = group.data.group.id || group.data.group._id;

  const add = await fetchJson(`/api/chat/groups/${groupId}/members`, {
    method: 'POST',
    headers: auth(tokenB),
    body: JSON.stringify({ userIds: [userA.id] }),
  });
  assert(add.status === 200, 'addMembers failed');
  assert(
    Array.isArray(add.data.notAllowed) &&
      add.data.notAllowed.includes(String(userA.id)),
    'A should not have been added to the group'
  );
  const inGroup = (add.data.group.members || []).some(
    (m) => String(m.id) === String(userA.id)
  );
  assert(!inGroup, 'A ended up in the group despite invites=nobody');
  console.log('✓ Invites=Nobody keeps the person out of the group\n');

  // ------------------------------------------------------------- GET privacy
  console.log('[Test 8] GET /api/chat/privacy round-trips the audiences…');
  const getPriv = await fetchJson('/api/chat/privacy', { headers: auth(tokenA) });
  assert(getPriv.status === 200, 'get privacy failed');
  const aud = getPriv.data.privacy.audiences;
  assert(aud.messages.audience === 'nobody', 'messages audience not persisted');
  assert(
    aud.messages.alwaysShare.includes(String(userB.id)),
    'alwaysShare exception not persisted'
  );
  assert(aud.profilePhoto.audience === 'nobody', 'profilePhoto audience not persisted');
  console.log('✓ Privacy profile round-trips correctly\n');

  server.close(() => {
    console.log('====================================================');
    console.log('   All Privacy Enforcement Tests PASSED!             ');
    console.log('====================================================');
    process.exit(0);
  });
}

runTests().catch((err) => {
  console.error('\n❌ Privacy Enforcement Tests Failed:', err);
  process.exit(1);
});
