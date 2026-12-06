/**
 * SafeBlog - profile status smoke test.
 *
 * Covers:
 *  1. GET  /api/chat/status/me                 (no status yet)
 *  2. PUT  /api/chat/status/me                 (text / image / video / link)
 *  3. GET  /api/chat/status/feed               (contacts' statuses)
 *  4. GET  /api/chat/status/user/:userId       (profile status)
 *  5. validation (bad type / bad link / empty text)
 *  6. DELETE /api/chat/status/me
 */
const http = require('http');
const app = require('../api/index');
const { User, PrivateChat, Status } = require('../models');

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
    email: `status_a_${timestamp}@test.local`,
    username: `status_a_${timestamp}`,
    displayName: 'Status Alice',
    blogPin: '1234',
    safePin: '9999',
  };
  const userB = {
    email: `status_b_${timestamp}@test.local`,
    username: `status_b_${timestamp}`,
    displayName: 'Status Bob',
    blogPin: '4321',
    safePin: '8888',
  };

  const register = async (user) => {
    const res = await fetchJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(user),
    });
    if (res.status !== 201) {
      throw new Error(`register failed: ${JSON.stringify(res.data)}`);
    }
    return res.data;
  };

  const login = async (user) => {
    const res = await fetchJson('/api/auth/verify-pin', {
      method: 'POST',
      body: JSON.stringify({ identifier: user.username, pin: user.safePin }),
    });
    if (res.status !== 200) {
      throw new Error(`login failed: ${JSON.stringify(res.data)}`);
    }
    return res.data;
  };

  try {
    console.log('[Setup] Registering test users...');
    await register(userA);
    await register(userB);
    const loginA = await login(userA);
    const loginB = await login(userB);
    const authA = { Authorization: `Bearer ${loginA.token}` };
    const authB = { Authorization: `Bearer ${loginB.token}` };

    console.log('[Test 1] Empty status...');
    const empty = await fetchJson('/api/chat/status/me', { headers: authA });
    if (empty.status !== 200 || empty.data.status !== null) {
      throw new Error(`expected empty status: ${JSON.stringify(empty.data)}`);
    }

    console.log('[Test 2] Text status...');
    const text = await fetchJson('/api/chat/status/me', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ type: 'text', text: 'Building something new today.' }),
    });
    if (
      text.status !== 200 ||
      text.data.status?.type !== 'text' ||
      text.data.status?.text !== 'Building something new today.' ||
      text.data.status?.author?.username !== userA.username
    ) {
      throw new Error(`text status failed: ${JSON.stringify(text.data)}`);
    }

    console.log('[Test 3] Image status on the contact...');
    const imagePayload = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP';
    const image = await fetchJson('/api/chat/status/me', {
      method: 'PUT',
      headers: authB,
      body: JSON.stringify({
        type: 'image',
        mediaUrl: imagePayload,
        mediaMimeType: 'image/jpeg',
        fileName: 'photo.jpg',
        fileSize: 32,
        text: 'A tiny test photo',
      }),
    });
    if (
      image.status !== 200 ||
      image.data.status?.type !== 'image' ||
      image.data.status?.mediaUrl !== imagePayload
    ) {
      throw new Error(`image status failed: ${JSON.stringify(image.data)}`);
    }

    console.log('[Test 4] Conversation + contact feed...');
    const conv = await fetchJson('/api/chat/conversations', {
      method: 'POST',
      headers: authA,
      body: JSON.stringify({ recipientId: loginB.user.id }),
    });
    if (conv.status !== 200) {
      throw new Error(`conversation failed: ${JSON.stringify(conv.data)}`);
    }

    const feed = await fetchJson('/api/chat/status/feed', { headers: authA });
    const bobStatus = (feed.data.statuses || []).find(
      (status) => status.userId === loginB.user.id
    );
    if (
      feed.status !== 200 ||
      !bobStatus ||
      bobStatus.type !== 'image' ||
      bobStatus.author?.displayName !== 'Status Bob'
    ) {
      throw new Error(`feed missing Bob's status: ${JSON.stringify(feed.data)}`);
    }

    console.log('[Test 5] Status on a user profile...');
    const profileStatus = await fetchJson(
      `/api/chat/status/user/${loginB.user.id}`,
      { headers: authA }
    );
    if (
      profileStatus.status !== 200 ||
      profileStatus.data.status?.type !== 'image'
    ) {
      throw new Error(`profile status failed: ${JSON.stringify(profileStatus.data)}`);
    }

    console.log('[Test 6] YouTube link status (thumbnail derived)...');
    const link = await fetchJson('/api/chat/status/me', {
      method: 'PUT',
      headers: authB,
      body: JSON.stringify({
        type: 'link',
        linkUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        linkTitle: 'A video link',
      }),
    });
    if (
      link.status !== 200 ||
      link.data.status?.type !== 'link' ||
      link.data.status?.linkThumbnailUrl !==
        'https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg'
    ) {
      throw new Error(`link status failed: ${JSON.stringify(link.data)}`);
    }

    console.log('[Test 7] Video status...');
    const video = await fetchJson('/api/chat/status/me', {
      method: 'PUT',
      headers: authB,
      body: JSON.stringify({
        type: 'video',
        mediaUrl: 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb20=',
        mediaMimeType: 'video/mp4',
        fileName: 'clip.mp4',
        fileSize: 16,
      }),
    });
    if (
      video.status !== 200 ||
      video.data.status?.type !== 'video' ||
      video.data.status?.mediaMimeType !== 'video/mp4'
    ) {
      throw new Error(`video status failed: ${JSON.stringify(video.data)}`);
    }

    console.log('[Test 8] Validation...');
    const badType = await fetchJson('/api/chat/status/me', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ type: 'audio', text: 'nope' }),
    });
    if (badType.status !== 400) {
      throw new Error(`bad type should be 400, got ${badType.status}`);
    }

    const emptyText = await fetchJson('/api/chat/status/me', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ type: 'text', text: '   ' }),
    });
    if (emptyText.status !== 400) {
      throw new Error(`empty text should be 400, got ${emptyText.status}`);
    }

    const badLink = await fetchJson('/api/chat/status/me', {
      method: 'PUT',
      headers: authA,
      body: JSON.stringify({ type: 'link', linkUrl: 'javascript:alert(1)' }),
    });
    if (badLink.status !== 400) {
      throw new Error(`bad link should be 400, got ${badLink.status}`);
    }

    console.log('[Test 9] Delete status...');
    const removed = await fetchJson('/api/chat/status/me', {
      method: 'DELETE',
      headers: authB,
    });
    if (removed.status !== 200 || removed.data.success !== true) {
      throw new Error(`delete status failed: ${JSON.stringify(removed.data)}`);
    }
    const afterDelete = await fetchJson('/api/chat/status/me', { headers: authB });
    if (afterDelete.data.status !== null) {
      throw new Error(`status should be gone: ${JSON.stringify(afterDelete.data)}`);
    }

    console.log('====================================================');
    console.log('   ALL PROFILE STATUS TESTS PASSED');
    console.log('====================================================');
  } finally {
    server.close();
    const emails = [userA.email, userB.email];
    const users = await User.find({ email: { $in: emails } }).select('_id');
    const ids = users.map((user) => user._id);
    await Status.deleteMany({ user: { $in: ids } });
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
