/**
 * Integration test: GIF messages.
 *
 *   - a gif message (messageType 'gif' + imageUrl) is accepted and stored
 *   - the conversation list preview shows the GIF badge
 *   - a gif message WITHOUT imageUrl is rejected (400)
 *   - a GIF imageUrl survives the round-trip untouched (no re-encoding)
 *   - old documents still load: non-gif messages keep working
 */
const BASE = 'http://127.0.0.1:5598';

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
  const server = app.listen(5598);
  await new Promise((r) => server.once('listening', r));
  console.log('✓ test API listening on 5598');

  const stamp = Date.now();
  const defs = [
    { email: `gif_a_${stamp}@t.io`, username: `gifa${stamp}`, displayName: 'Gif A', blogPin: '1111', safePin: '2222' },
    { email: `gif_b_${stamp}@t.io`, username: `gifb${stamp}`, displayName: 'Gif B', blogPin: '3333', safePin: '4444' },
  ];
  const createdIds = [];

  try {
    for (const u of defs) {
      const r = await req('/api/auth/register', { method: 'POST', body: u });
      if (r.status !== 201) throw new Error('register failed');
      const pin = await req('/api/auth/verify-pin', { method: 'POST', body: { identifier: u.username, pin: u.safePin } });
      if (pin.status !== 200) throw new Error('verify-pin failed');
      u.token = pin.data.token;
      u.id = pin.data.user.id;
      createdIds.push(u.id);
    }
    console.log('✓ two users registered (SECRET mode)');

    const conv = await req('/api/chat/conversations', { method: 'POST', token: defs[0].token, body: { recipientId: defs[1].id } });
    const chatId = conv.data.conversation._id;
    console.log('✓ conversation', chatId);

    // --- a bundled-pack GIF marker message ---
    const gif = await req('/api/chat/messages', {
      method: 'POST', token: defs[0].token,
      body: { chatId, text: '', imageUrl: 'gif://heart_beat.gif', messageType: 'gif' },
    });
    if (gif.status !== 201) throw new Error('gif send failed ' + JSON.stringify(gif.data));
    const gifMsg = gif.data.message;
    if (gifMsg.messageType !== 'gif') throw new Error('messageType not stored as gif');
    if (gifMsg.imageUrl !== 'gif://heart_beat.gif') throw new Error('imageUrl marker not preserved');
    console.log('✓ gif message stored with its gif:// marker');

    // --- the chat list shows a GIF badge ---
    const list = await req('/api/chat/conversations', { token: defs[0].token });
    const preview = list.data.conversations.find((c) => c.id === chatId).lastMessage.preview;
    if (!preview.includes('GIF')) throw new Error('preview is not a GIF badge: ' + preview);
    console.log('✓ conversation preview:', JSON.stringify(preview));

    // --- a gif message with a captcha text gets "GIF caption" ---
    const capped = await req('/api/chat/messages', {
      method: 'POST', token: defs[0].token,
      body: { chatId, text: 'look at this', imageUrl: 'gif://party.gif', messageType: 'gif' },
    });
    if (capped.status !== 201) throw new Error('gif+caption send failed');
    const list2 = await req('/api/chat/conversations', { token: defs[0].token });
    const preview2 = list2.data.conversations.find((c) => c.id === chatId).lastMessage.preview;
    if (preview2 !== '🎞 look at this') throw new Error('bad gif caption preview: ' + preview2);
    console.log('✓ gif caption preview:', JSON.stringify(preview2));

    // --- a real animated GIF (base64 data URI) round-trips byte-identical ---
    const gifBytes = Buffer.from('GIF89a' + 'x'.repeat(64), 'ascii').toString('base64');
    const raw = await req('/api/chat/messages', {
      method: 'POST', token: defs[0].token,
      body: { chatId, text: '', imageUrl: `data:image/gif;base64,${gifBytes}`, messageType: 'gif' },
    });
    if (raw.status !== 201) throw new Error('data-uri gif send failed');
    if (raw.data.message.imageUrl !== `data:image/gif;base64,${gifBytes}`) {
      throw new Error('data-uri gif payload was altered');
    }
    console.log('✓ gallery GIF (base64 data URI) round-trips untouched');

    // --- gif without a payload is refused ---
    const bad = await req('/api/chat/messages', {
      method: 'POST', token: defs[0].token,
      body: { chatId, text: '', messageType: 'gif' },
    });
    if (bad.status !== 400) throw new Error(`gif without imageUrl should be 400, got ${bad.status}`);
    console.log('✓ gif without imageUrl refused (400):', bad.data.error);

    // --- plain text messages still work (no regression) ---
    const text = await req('/api/chat/messages', { method: 'POST', token: defs[0].token, body: { chatId, text: 'plain' } });
    if (text.status !== 201) throw new Error('plain text send broke');
    console.log('✓ plain text messages still work');

    // --- receiver sees the gif in history ---
    const hist = await req(`/api/chat/conversations/${chatId}/messages`, { token: defs[1].token });
    const incoming = hist.data.messages.find((m) => m._id === gifMsg._id);
    if (!incoming) throw new Error('gif message missing from history');
    if (incoming.messageType !== 'gif') throw new Error('history lost the gif type');
    console.log('✓ receiver sees the gif message in history');

    console.log('\n✅ gif message test passed');
  } finally {
    const { Message, PrivateChat, User } = require('../models');
    const convs = await PrivateChat.find({ participants: { $in: createdIds } }).select('_id');
    await Message.deleteMany({ chatId: { $in: convs.map((c) => c._id) } });
    await PrivateChat.deleteMany({ _id: { $in: convs.map((c) => c._id) } });
    await User.deleteMany({ _id: { $in: createdIds } });
    server.close();
    process.exit(0);
  }
};

run().catch((e) => { console.error('\n❌ gif message test FAILED:', e.message); process.exit(1); });