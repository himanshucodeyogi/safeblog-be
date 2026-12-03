/**
 * SafeBlog - Telegram-style profile customization smoke test.
 *
 * Covers:
 *  1. PUT /api/auth/profile                        (own profile: name, bio, photo, color, emoji)
 *  2. POST /api/chat/conversations                 (create 1-on-1 chat)
 *  3. PUT /api/chat/conversations/:id/contact-profile (local custom name/emoji/color)
 *  4. GET /api/chat/conversations                  (effective contact view per viewer + reset)
 */
const http = require('http');
const app = require('../api/index');
const { User, PrivateChat } = require('../models');

// Unicode escapes keep this file pure ASCII (no encoding surprises).
const EMOJI_SUNGLASSES = '\u{1F60E}';
const EMOJI_FIRE = '\u{1F525}';
const EMOJI_PARTY = '\u{1F389}';

async function runTests() {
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

  const timestamp = Date.now();
  const userA = {
    email: `alice_${timestamp}@test.local`,
    username: `alice_${timestamp}`,
    displayName: 'Alice Real',
    blogPin: '1234',
    safePin: '9999',
  };
  const userB = {
    email: `bob_${timestamp}@test.local`,
    username: `bob_${timestamp}`,
    displayName: 'Bob Real',
    blogPin: '4321',
    safePin: '8888',
  };
  const userC = {
    email: `carol_${timestamp}@test.local`,
    username: `carol_${timestamp}`,
    displayName: 'Carol Real',
    blogPin: '1111',
    safePin: '7777',
  };

  const register = async (u) => {
    const res = await fetchJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(u),
    });
    if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.data)}`);
    return res.data;
  };

  const login = async (u) => {
    const res = await fetchJson('/api/auth/verify-pin', {
      method: 'POST',
      body: JSON.stringify({ identifier: u.username, pin: u.safePin }),
    });
    if (res.status !== 200) throw new Error(`login failed: ${JSON.stringify(res.data)}`);
    return res.data;
  };

  try {
    console.log('[Setup] Registering three test users...');
    const regA = await register(userA);
    const regB = await register(userB);
    const regC = await register(userC);

    // ---------- 1. Own profile update (global) ----------
    console.log('[Test 1] PUT /api/auth/profile ...');
    const loginA = await login(userA);
    const authA = { Authorization: `Bearer ${loginA.token}` };

    const upd = await fetchJson('/api/auth/profile', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({
        displayName: 'Alice Customized',
        bio: 'Bio from test',
        profileColor: 'violet',
        emojiStatus: EMOJI_SUNGLASSES,
      }),
    });
    if (upd.status !== 200 ||
        upd.data.user?.profileColor !== 'violet' ||
        upd.data.user?.emojiStatus !== EMOJI_SUNGLASSES ||
        upd.data.user?.displayName !== 'Alice Customized') {
      throw new Error(`profile update failed: ${JSON.stringify(upd.data)}`);
    }

    const badColor = await fetchJson('/api/auth/profile', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ profileColor: 'not-a-color' }),
    });
    if (badColor.status !== 400) throw new Error('invalid color should be rejected');

    // Photo (base64 data URL) must be accepted and echoed back
    const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP';
    const photoUpd = await fetchJson('/api/auth/profile', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ avatarUrl: photo }),
    });
    if (photoUpd.status !== 200 || photoUpd.data.user?.avatarUrl !== photo) {
      throw new Error(`photo update failed: ${JSON.stringify(photoUpd.data)}`);
    }
    console.log('  own profile updated (name, bio, color, emoji, photo)\n');

    // Username change: valid new handle is accepted, taken handle is rejected
    const newUsername = `alice_${timestamp}x`;
    const unameUpd = await fetchJson('/api/auth/profile', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ username: newUsername }),
    });
    if (unameUpd.status !== 200 || unameUpd.data.user?.username !== newUsername) {
      throw new Error(`username change failed: ${JSON.stringify(unameUpd.data)}`);
    }
    const takenUsername = await fetchJson('/api/auth/profile', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ username: userB.username }), // Bob's handle
    });
    if (takenUsername.status !== 409) {
      throw new Error(`taken username should be rejected with 409, got ${takenUsername.status}`);
    }
    const badUsername = await fetchJson('/api/auth/profile', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ username: 'no!' }),
    });
    if (badUsername.status !== 400) {
      throw new Error(`invalid username should be rejected with 400, got ${badUsername.status}`);
    }
    console.log('  username changed + taken/invalid handled\n');

    // ---------- 2. Create conversation ----------
    console.log('[Test 2] Create conversation...');
    const convRes = await fetchJson('/api/chat/conversations', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ recipientId: regB.user.id }),
    });
    if (convRes.status !== 200) throw new Error(`conversation failed: ${JSON.stringify(convRes.data)}`);
    const chatId = convRes.data.conversation._id;
    console.log(`  conversation ${chatId}\n`);

    // ---------- 3. Local contact customization ----------
    console.log('[Test 3] PUT contact-profile ...');
    const custom = await fetchJson(`/api/chat/conversations/${chatId}/contact-profile`, {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ displayName: 'Bob Honey', emojiStatus: EMOJI_FIRE, profileColor: 'teal' }),
    });
    if (custom.status !== 200 ||
        custom.data.contact?.displayName !== 'Bob Honey' ||
        custom.data.contact?.emojiStatus !== EMOJI_FIRE ||
        custom.data.contact?.profileColor !== 'teal' ||
        custom.data.contact?.customName !== 'Bob Honey' ||
        custom.data.contact?.realDisplayName !== 'Bob Real') {
      throw new Error(`contact customization failed: ${JSON.stringify(custom.data)}`);
    }
    console.log('  A sees custom name/emoji/color for Bob\n');

    // B's own view of the chat must still show A's REAL (global) profile
    const loginB = await login(userB);
    const authB = { Authorization: `Bearer ${loginB.token}` };
    const listB = await fetchJson('/api/chat/conversations', { headers: authB });
    const chatFromB = (listB.data.conversations || []).find((c) => c.id === chatId);
    if (!chatFromB ||
        chatFromB.contact.displayName !== 'Alice Customized' ||
        chatFromB.contact.customName !== '') {
      throw new Error(`B should see A's real (global) profile: ${JSON.stringify(chatFromB?.contact)}`);
    }
    console.log('  B sees A\'s real profile (no local override leak)\n');

    // A's list view must apply the override (effective name + initials)
    const listA = await fetchJson('/api/chat/conversations', { headers: authA });
    const chatFromA = (listA.data.conversations || []).find((c) => c.id === chatId);
    if (!chatFromA ||
        chatFromA.contact.displayName !== 'Bob Honey' ||
        chatFromA.contact.initials !== 'BO' ||
        chatFromA.contact.emojiStatus !== EMOJI_FIRE ||
        chatFromA.contact.profileColor !== 'teal') {
      throw new Error(`A list view should show customization: ${JSON.stringify(chatFromA?.contact)}`);
    }
    console.log('  A list view shows custom name/initials/emoji/color\n');

    // ---------- 3b. Name-only override keeps the contact's real emoji/color ----------
    console.log('[Test 3b] Name-only override fallback...');
    const bobProfile = await fetchJson('/api/auth/profile', {
      method: 'PUT',
      headers: authB,
      body: JSON.stringify({ profileColor: 'coral', emojiStatus: EMOJI_PARTY }),
    });
    if (bobProfile.status !== 200) throw new Error(`bob profile update failed: ${JSON.stringify(bobProfile.data)}`);

    const nameOnly = await fetchJson(`/api/chat/conversations/${chatId}/contact-profile`, {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ displayName: 'Bob Honey' }), // no emoji/color
    });
    if (nameOnly.status !== 200 ||
        nameOnly.data.contact?.displayName !== 'Bob Honey' ||
        nameOnly.data.contact?.emojiStatus !== EMOJI_PARTY ||
        nameOnly.data.contact?.profileColor !== 'coral' ||
        nameOnly.data.contact?.realEmojiStatus !== EMOJI_PARTY) {
      throw new Error(`name-only override should keep real emoji/color: ${JSON.stringify(nameOnly.data)}`);
    }
    console.log('  name-only override keeps the real emoji status & color\n');

    // ---------- 4. Reset ----------
    console.log('[Test 4] Reset contact customization...');
    const reset = await fetchJson(`/api/chat/conversations/${chatId}/contact-profile`, {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ reset: true }),
    });
    if (reset.status !== 200 ||
        reset.data.reset !== true ||
        reset.data.contact?.displayName !== 'Bob Real' ||
        reset.data.contact?.customName !== '') {
      throw new Error(`reset failed: ${JSON.stringify(reset.data)}`);
    }
    console.log('  reset restored the real contact profile\n');

    // ---------- 5. Non-participant must be rejected ----------
    console.log('[Test 5] Non-participant rejection...');
    const loginC = await login(userC);
    const forbidden = await fetchJson(`/api/chat/conversations/${chatId}/contact-profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${loginC.token}` },
      body: JSON.stringify({ displayName: 'Hacked' }),
    });
    if (forbidden.status !== 403) {
      throw new Error(`non-participant should get 403, got ${forbidden.status}: ${JSON.stringify(forbidden.data)}`);
    }
    console.log('  non-participant rejected with 403\n');

    // ---------- 6. PIN change ----------
    console.log('[Test 6] PUT /api/auth/pins ...');
    const pinChange = await fetchJson('/api/auth/pins', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ currentSafePin: '9999', newBlogPin: '5678', newSafePin: '5432' }),
    });
    if (pinChange.status !== 200 || pinChange.data.success !== true) {
      throw new Error(`pin change failed: ${JSON.stringify(pinChange.data)}`);
    }

    const wrongPin = await fetchJson('/api/auth/pins', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ currentSafePin: '0000', newSafePin: '1111' }),
    });
    if (wrongPin.status !== 401) {
      throw new Error(`wrong current PIN should be 401, got ${wrongPin.status}`);
    }

    const badPinFormat = await fetchJson('/api/auth/pins', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ currentSafePin: '5432', newSafePin: '12' }),
    });
    if (badPinFormat.status !== 400) {
      throw new Error(`invalid new PIN should be 400, got ${badPinFormat.status}`);
    }

    const samePins = await fetchJson('/api/auth/pins', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ currentSafePin: '5432', newBlogPin: '7777', newSafePin: '7777' }),
    });
    if (samePins.status !== 400) {
      throw new Error(`identical PINs should be 400, got ${samePins.status}`);
    }

    // The new Safe PIN must actually unlock SECRET mode now
    const relogin = await login({
      ...userA,
      username: newUsername,
      safePin: '5432',
    });
    if (relogin.mode !== 'SECRET') {
      throw new Error(`new safe PIN should unlock SECRET mode, got ${relogin.mode}`);
    }
    console.log('  pin change verified (new Safe PIN unlocks SECRET mode)\n');

    console.log('====================================================');
    console.log('   ALL PROFILE CUSTOMIZATION TESTS PASSED');
    console.log('====================================================');
  } finally {
    server.close();
    // Clean up test users + their chats
    const emails = [userA.email, userB.email, userC.email];
    const users = await User.find({ email: { $in: emails } }).select('_id');
    const ids = users.map((u) => u._id);
    await PrivateChat.deleteMany({ participants: { $in: ids } });
    await User.deleteMany({ _id: { $in: ids } });
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST FAILED:', err.message);
    process.exit(1);
  });