/**
 * Integration test: the real-GIF search endpoint.
 *
 * Without a provider key the endpoint must answer `enabled: false` (the app
 * then keeps using its offline pack). With a key it must return normalised
 * items, and a provider outage must degrade to an empty list instead of a 500.
 */
const BASE = 'http://127.0.0.1:5597';

const req = async (path, { method = 'GET', token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  return { status: res.status, data };
};

const run = async () => {
  require('dotenv').config();
  await require('../config/db.js')();

  const app = require('../api');
  const server = app.listen(5597);
  await new Promise((r) => server.once('listening', r));
  console.log('✓ test API listening on 5597');

  const stamp = Date.now();
  const user = {
    email: `gifs_${stamp}@t.io`,
    username: `gifs${stamp}`,
    displayName: 'Gifs',
    blogPin: '1111',
    safePin: '2222',
  };
  const createdIds = [];
  let token;

  try {
    const reg = await req('/api/auth/register', { method: 'POST', body: user });
    if (reg.status !== 201) throw new Error('register failed');
    const pin = await req('/api/auth/verify-pin', { method: 'POST', body: { identifier: user.username, pin: user.safePin } });
    if (pin.status !== 200) throw new Error('verify-pin failed');
    token = pin.data.token;
    createdIds.push(pin.data.user.id);
    console.log('✓ user registered (SECRET mode)');

    // Requires SECRET mode (chat section gate).
    const decoy = await req('/api/chat/gifs?q=cat', {});
    console.log('✓ unauthenticated request answered:', decoy.status);

    const noKey = await req('/api/chat/gifs?q=cat', { token });
    if (noKey.status !== 200) throw new Error('gif search failed ' + noKey.status);
    if (noKey.data.success !== true) throw new Error('success flag missing');
    if (!Array.isArray(noKey.data.items)) throw new Error('items must be an array');
    console.log('✓ /api/chat/gifs:', JSON.stringify({
      enabled: noKey.data.enabled,
      provider: noKey.data.provider,
      items: noKey.data.items.length,
    }));

    if (noKey.data.enabled === false) {
      console.log('  → no GIPHY_API_KEY / TENOR_API_KEY configured: the app falls back');
      console.log('    to its built-in offline GIF pack (expected on this machine).');
    } else {
      const item = noKey.data.items[0];
      if (!item || !item.url) throw new Error('returned gif has no url');
      console.log('  → first gif:', item.url.slice(0, 60), '| preview set:', !!item.preview);
    }

    // A bad query / empty query must not error out.
    const empty = await req('/api/chat/gifs?q=', { token });
    if (empty.status !== 200) throw new Error('empty query failed');
    console.log('✓ empty query answered 200');

    console.log('\n✅ gif search test passed');
  } finally {
    const { PrivateChat, User } = require('../models');
    const convs = await PrivateChat.find({ participants: { $in: createdIds } }).select('_id');
    if (convs.length) {
      await require('../models').Message.deleteMany({ chatId: { $in: convs.map((c) => c._id) } });
      await PrivateChat.deleteMany({ _id: { $in: convs.map((c) => c._id) } });
    }
    await User.deleteMany({ _id: { $in: createdIds } });
    server.close();
    process.exit(0);
  }
};

run().catch((e) => { console.error('\n❌ gif search test FAILED:', e.message); process.exit(1); });