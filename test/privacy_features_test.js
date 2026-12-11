/**
 * Enforcement tests for the newly backed features:
 *   - Phone number / Birthday / Saved music / Gifts visibility audiences.
 *   - Message forwarding + the "Forwarded messages" audience.
 *   - Calls (signalling + history) + the "Who can call me" audience.
 *
 * Run with: node test/privacy_features_test.js
 */
const http = require('http');
const app = require('../api/index');
const { User } = require('../models');

async function runTests() {
  console.log('====================================================');
  console.log('   Privacy Features Enforcement Test Suite            ');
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
  const auth = (t) => ({ Authorization: `Bearer ${t}` });
  const patch = (token, privacy) =>
    fetchJson('/api/chat/privacy', {
      method: 'PATCH',
      headers: auth(token),
      body: JSON.stringify({ privacy }),
    });
  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };

  const ts = Date.now();
  const register = async (name, safePin) => {
    const reg = await fetchJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: `${name}_${ts}@safeblog.test`,
        username: `${name}_${ts}`,
        displayName: name,
        bio: 'bio',
        blogPin: '1234',
        safePin,
      }),
    });
    assert(reg.status === 201, `register ${name} failed`);
    const login = await fetchJson('/api/auth/verify-pin', {
      method: 'POST',
      body: JSON.stringify({ identifier: reg.data.user.username, pin: safePin }),
    });
    assert(login.data.token, `login ${name} failed`);
    return { user: reg.data.user, token: login.data.token };
  };

  const A = await register('ft_alice', '9999');
  const B = await register('ft_bob', '8888');
  const C = await register('ft_carol', '7777');

  // -------------------------------------------------------- profile fields
  console.log('[Test 1] Profile fields persist + show by default…');
  const upd = await fetchJson('/api/auth/profile', {
    method: 'PUT',
    headers: auth(A.token),
    body: JSON.stringify({
      phoneNumber: '+91 98765 43210',
      birthday: '1995-06-15',
      savedMusic: [{ title: 'Kesariya', artist: 'Arijit', url: '' }],
    }),
  });
  assert(upd.status === 200, 'profile update failed');
  assert(upd.data.user.phoneNumber === '+91 98765 43210', 'phone not saved');
  assert(upd.data.user.birthday === '1995-06-15', 'birthday not saved');
  assert(upd.data.user.savedMusic.length === 1, 'savedMusic not saved');

  // Give A a gift directly (no public send endpoint yet).
  await User.findByIdAndUpdate(A.user.id, {
    gifts: [{ from: B.user.id, fromName: 'Bob', emoji: '🎁', title: 'Rose' }],
  });

  let search = await fetchJson(`/api/chat/users/search?q=${A.user.username}`, {
    headers: auth(B.token),
  });
  let found = search.data.users.find((u) => String(u._id) === String(A.user.id));
  assert(found, 'search did not return A');
  assert(found.phoneNumber === '+91 98765 43210', 'phone should be visible');
  assert(found.birthday === '1995-06-15', 'birthday should be visible');
  assert(found.savedMusic.length === 1, 'savedMusic should be visible');
  assert(found.gifts.length === 1, 'gifts should be visible');
  console.log('✓ Phone / birthday / music / gifts visible by default\n');

  console.log('[Test 2] Restricting each field to Nobody…');
  let res = await patch(A.token, {
    phoneNumber: { audience: 'nobody', alwaysShare: [], neverShare: [] },
    birthday: { audience: 'nobody', alwaysShare: [], neverShare: [] },
    savedMusic: { audience: 'nobody', alwaysShare: [], neverShare: [] },
    gifts: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  assert(res.status === 200, 'privacy patch failed');

  search = await fetchJson(`/api/chat/users/search?q=${A.user.username}`, {
    headers: auth(B.token),
  });
  found = search.data.users.find((u) => String(u._id) === String(A.user.id));
  assert(found.phoneNumber === '' && found.phoneHidden === true, 'phone leaked');
  assert(found.birthday === '' && found.birthdayHidden === true, 'birthday leaked');
  assert(found.savedMusic.length === 0 && found.savedMusicHidden === true, 'music leaked');
  assert(found.gifts.length === 0 && found.giftsHidden === true, 'gifts leaked');
  console.log('✓ All four fields hidden from another user\n');

  // Give them back for the remaining tests.
  await patch(A.token, {
    phoneNumber: { audience: 'everybody' },
    birthday: { audience: 'everybody' },
    savedMusic: { audience: 'everybody' },
    gifts: { audience: 'everybody' },
  });

  // --------------------------------------------------------------- catch-up
  console.log('[Test 3] Forwarding keeps the author’s link when allowed…');
  const convAC = await fetchJson('/api/chat/conversations', {
    method: 'POST',
    headers: auth(A.token),
    body: JSON.stringify({ recipientId: C.user.id }),
  });
  const chatAC = convAC.data.conversation._id;
  const convCB = await fetchJson('/api/chat/conversations', {
    method: 'POST',
    headers: auth(C.token),
    body: JSON.stringify({ recipientId: B.user.id }),
  });
  const chatCB = convCB.data.conversation._id;

  const sent = await fetchJson('/api/chat/messages', {
    method: 'POST',
    headers: auth(A.token),
    body: JSON.stringify({ chatId: chatAC, text: 'Forward me please' }),
  });
  assert(sent.status === 201, 'A→C send failed');
  const sourceId = sent.data.message._id;

  const fwd = await fetchJson(`/api/chat/messages/${sourceId}/forward`, {
    method: 'POST',
    headers: auth(C.token),
    body: JSON.stringify({ chatId: chatCB }),
  });
  assert(fwd.status === 201, `forward failed (${fwd.status})`);
  assert(fwd.data.message.text === 'Forward me please', 'forwarded text missing');
  assert(
    fwd.data.message.forwardedFromName === 'ft_alice' ||
      fwd.data.message.forwardedFromName === 'ft_alice_' + ts,
    `attribution should be present, got "${fwd.data.message.forwardedFromName}"`
  );
  console.log('✓ Forwarded message carries the author attribution\n');

  console.log('[Test 4] Forwarded messages = Nobody drops the attribution…');
  await patch(A.token, {
    forwardedMessages: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  const fwd2 = await fetchJson(`/api/chat/messages/${sourceId}/forward`, {
    method: 'POST',
    headers: auth(C.token),
    body: JSON.stringify({ chatId: chatCB, clientMessageId: `fwd-${ts}` }),
  });
  assert(fwd2.status === 201, 'second forward failed');
  assert(fwd2.data.message.forwardedFromName === '', 'attribution should be hidden');
  assert(fwd2.data.message.forwardedFrom, 'forwardedFrom id should still be stored');
  console.log('✓ Attribution dropped when the author hides it\n');

  // -------------------------------------------------------------------- calls
  console.log('[Test 5] Calls honour the "Who can call me" audience…');
  let call = await fetchJson('/api/chat/calls', {
    method: 'POST',
    headers: auth(A.token),
    body: JSON.stringify({ calleeId: B.user.id, type: 'voice' }),
  });
  assert(call.status === 201, `call create failed (${call.status})`);
  assert(call.data.call.direction === 'outgoing', 'call direction wrong');
  const callId = call.data.call.id;

  const answered = await fetchJson(`/api/chat/calls/${callId}`, {
    method: 'PATCH',
    headers: auth(B.token),
    body: JSON.stringify({ status: 'accepted' }),
  });
  assert(answered.status === 200, 'answer failed');
  const ended = await fetchJson(`/api/chat/calls/${callId}`, {
    method: 'PATCH',
    headers: auth(A.token),
    body: JSON.stringify({ status: 'ended', durationSeconds: 42 }),
  });
  assert(ended.data.call.status === 'ended', 'call not ended');
  assert(ended.data.call.durationSeconds === 42, 'duration not stored');

  const history = await fetchJson('/api/chat/calls', { headers: auth(B.token) });
  assert(history.status === 200 && history.data.calls.length >= 1, 'history empty');
  const seen = history.data.calls.find((c) => String(c.id) === String(callId));
  assert(seen && seen.direction === 'incoming', 'incoming history wrong');
  console.log('✓ Call placed, answered, ended + logged\n');

  console.log('[Test 6] Calls = Nobody blocks new calls…');
  await patch(B.token, {
    calls: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  const blocked = await fetchJson('/api/chat/calls', {
    method: 'POST',
    headers: auth(A.token),
    body: JSON.stringify({ calleeId: B.user.id }),
  });
  assert(blocked.status === 403, `expected 403, got ${blocked.status}`);
  assert(blocked.data.code === 'CALLS_BLOCKED', 'wrong block code');

  await patch(B.token, {
    calls: { audience: 'nobody', alwaysShare: [A.user.id], neverShare: [] },
  });
  const allowed = await fetchJson('/api/chat/calls', {
    method: 'POST',
    headers: auth(A.token),
    body: JSON.stringify({ calleeId: B.user.id }),
  });
  assert(allowed.status === 201, `always-share should allow (${allowed.status})`);
  console.log('✓ Calls blocked by Nobody, allowed via always-share\n');

  // -------------------------------------------------------------------- gifts
  console.log('[Test 7] Sending a real profile gift…');
  const giftRes = await fetchJson('/api/chat/gifts', {
    method: 'POST',
    headers: auth(A.token),
    body: JSON.stringify({ recipientId: C.user.id, emoji: '🌹', title: 'Rose' }),
  });
  assert(giftRes.status === 201, `gift send failed (${giftRes.status})`);
  const cUser = await User.findById(C.user.id).lean();
  assert(cUser.gifts.length === 1, 'gift not stored on the recipient');
  assert(cUser.gifts[0].emoji === '🌹', 'gift emoji not stored');

  // C allows gifts by default, so it shows on their public profile.
  const cSearch = await fetchJson(`/api/chat/users/search?q=${C.user.username}`, {
    headers: auth(A.token),
  });
  const cFound = cSearch.data.users.find((u) => String(u._id) === String(C.user.id));
  assert(cFound && cFound.gifts.length === 1, 'gift should show on C profile');
  console.log('✓ Gift stored and shown on the recipient profile\n');

  console.log('[Test 8] Gifts respect the recipient’s messaging audience…');
  await patch(C.token, {
    messages: { audience: 'nobody', alwaysShare: [], neverShare: [] },
  });
  const giftBlocked = await fetchJson('/api/chat/gifts', {
    method: 'POST',
    headers: auth(A.token),
    body: JSON.stringify({ recipientId: C.user.id, emoji: '🎁', title: 'X' }),
  });
  assert(giftBlocked.status === 403, `expected 403, got ${giftBlocked.status}`);
  assert(giftBlocked.data.code === 'MESSAGES_BLOCKED', 'wrong gift block code');
  console.log('✓ Gift blocked when messages are restricted to Nobody\n');

  server.close(() => {
    console.log('====================================================');
    console.log('   All Privacy Feature Tests PASSED!                  ');
    console.log('====================================================');
    process.exit(0);
  });
}

runTests().catch((err) => {
  console.error('\n❌ Privacy Feature Tests Failed:', err);
  process.exit(1);
});
