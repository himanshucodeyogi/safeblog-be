/**
 * Integration test: the 1-minute message edit window.
 *
 * Boots the real Express API in-process, creates two fresh users, opens a
 * conversation, sends a message, then checks that:
 *   - the sender can edit it inside the window (isEdited + new text)
 *   - the receiver sees the edit through the /api/chat/messages history
 *   - the receiver CANNOT edit the sender's message (403)
 *   - editing is refused once the message is older than 60s
 *   - an empty text is refused
 *
 * Self-cleaning: every user / chat / message it creates is removed again.
 */
const BASE = 'http://127.0.0.1:5599';

const api = {};
async function req(path, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  return { status: res.status, data };
}

const run = async () => {
  require('dotenv').config();
  await require('../config/db.js')();

  const app = require('../api').default || require('../api');
  const server = app.listen(5599);
  await new Promise((r) => server.once('listening', r));
  console.log('✓ test API listening on 5599');

  const stamp = Date.now();
  const users = {
    a: { email: `edit_a_${stamp}@t.io`, username: `edita${stamp}`, displayName: 'Ed A', blogPin: '1111', safePin: '2222' },
    b: { email: `edit_b_${stamp}@t.io`, username: `editb${stamp}`, displayName: 'Ed B', blogPin: '3333', safePin: '4444' },
  };
  const createdIds = [];
  const createdMessages = [];

  try {
    for (const u of Object.values(users)) {
      const r = await req('/api/auth/register', { method: 'POST', body: u });
      if (r.status !== 201) throw new Error('register failed: ' + JSON.stringify(r.data));
      createdIds.push(r.data.user.id);
      // Chat lives behind the SECRET interface — exchange the safe PIN for a
      // SECRET-mode token (the register token is a DECOY-mode one).
      const pin = await req('/api/auth/verify-pin', { method: 'POST', body: { identifier: u.username, pin: u.safePin } });
      if (pin.status !== 200) throw new Error('verify-pin failed: ' + JSON.stringify(pin.data));
      u.token = pin.data.token;
      u.id = pin.data.user.id;
    }
    console.log('✓ two users registered (SECRET mode)');

    const conv = await req('/api/chat/conversations', { method: 'POST', token: users.a.token, body: { recipientId: users.b.id } });
    if (conv.status !== 200) throw new Error('conversation failed ' + conv.status + ' ' + JSON.stringify(conv.data));
    const chatId = conv.data.conversation._id;
    console.log('✓ conversation', chatId);

    // --- send ---
    const sent = await req('/api/chat/messages', {
      method: 'POST', token: users.a.token,
      body: { chatId, text: 'original text' },
    });
    if (sent.status !== 201) throw new Error('send failed ' + JSON.stringify(sent.data));
    const msgId = sent.data.message._id;
    createdMessages.push(msgId);
    if (sent.data.message.isEdited) throw new Error('fresh message must not be edited');
    console.log('✓ message sent');

    // --- edit inside the window ---
    const edited = await req(`/api/chat/messages/${msgId}`, {
      method: 'PUT', token: users.a.token, body: { text: 'fixed text' },
    });
    if (edited.status !== 200) throw new Error('edit failed ' + JSON.stringify(edited.data));
    if (edited.data.message.text !== 'fixed text') throw new Error('edit text not applied');
    if (!edited.data.message.isEdited) throw new Error('isEdited flag missing');
    if (!edited.data.message.editedAt) throw new Error('editedAt missing');
    console.log('✓ sender edited inside the window');

    // --- receiver sees the edit ---
    const hist = await req(`/api/chat/conversations/${chatId}/messages`, { token: users.b.token });
    const remote = hist.data.messages.find((m) => m._id === msgId);
    if (!remote) throw new Error('message missing in history');
    if (remote.text !== 'fixed text' || !remote.isEdited) {
      throw new Error(`receiver did not see the edit: ${JSON.stringify({ text: remote.text, isEdited: remote.isEdited })}`);
    }
    console.log('✓ receiver sees the edited text');

    // --- receiver cannot edit it ---
    const foreign = await req(`/api/chat/messages/${msgId}`, {
      method: 'PUT', token: users.b.token, body: { text: 'hijacked' },
    });
    if (foreign.status !== 403) throw new Error(`foreign edit should be 403, got ${foreign.status}`);
    console.log('✓ receiver cannot edit the sender message (403)');

    // --- empty text refused ---
    const empty = await req(`/api/chat/messages/${msgId}`, {
      method: 'PUT', token: users.a.token, body: { text: '   ' },
    });
    if (empty.status !== 400) throw new Error(`empty edit should be 400, got ${empty.status}`);
    console.log('✓ empty edit refused (400)');

    // --- expired window: backdate the timestamp past 60s ---
    const { Message } = require('../models');
    await Message.updateOne({ _id: msgId }, { timestamp: new Date(Date.now() - 61 * 1000) });
    const late = await req(`/api/chat/messages/${msgId}`, {
      method: 'PUT', token: users.a.token, body: { text: 'too late' },
    });
    if (late.status !== 403) throw new Error(`late edit should be 403, got ${late.status}`);
    console.log('✓ edit after 1 minute refused (403): ' + late.data.error);

    // --- the rejected edit must not have changed the stored text ---
    const after = await req(`/api/chat/conversations/${chatId}/messages`, { token: users.a.token });
    const stored = after.data.messages.find((m) => m._id === msgId);
    if (stored.text !== 'fixed text') throw new Error('rejected edit mutated the message');
    console.log('✓ rejected edit did not mutate the message');

    // --- a fresh message is still editable (window is per-message) ---
    const sent2 = await req('/api/chat/messages', { method: 'POST', token: users.a.token, body: { chatId, text: 'second' } });
    createdMessages.push(sent2.data.message._id);
    const edited2 = await req(`/api/chat/messages/${sent2.data.message._id}`, { method: 'PUT', token: users.a.token, body: { text: 'second edited' } });
    if (edited2.status !== 200) throw new Error('fresh message should be editable');
    console.log('✓ a new message gets its own 1-minute window');

    console.log('\n✅ edit-window test passed');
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

run().catch((e) => { console.error('\n❌ edit-window test FAILED:', e.message); process.exit(1); });