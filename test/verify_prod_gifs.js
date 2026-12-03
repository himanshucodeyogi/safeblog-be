/**
 * One-off production check: does the deployed backend serve online GIFs now?
 * Creates a single throwaway user, asks for GIFs, deletes the user again.
 */
const BASE = 'https://safeblog-be.wearepartnerha.workers.dev';

const req = async (path, { method = 'GET', token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch (_) { data = await res.text(); }
  return { status: res.status, data };
};

(async () => {
  const stamp = Date.now();
  const user = {
    email: `gifcheck_${stamp}@t.io`,
    username: `gifcheck${stamp}`,
    displayName: 'Gif Check',
    blogPin: '1111',
    safePin: '2222',
  };
  let userId = null;

  try {
    const reg = await req('/api/auth/register', { method: 'POST', body: user });
    if (reg.status !== 201) throw new Error('register failed: ' + JSON.stringify(reg.data).slice(0, 200));
    userId = reg.data.user?.id || reg.data.user?._id;
    console.log('✓ temp user created:', userId);

    const pin = await req('/api/auth/verify-pin', { method: 'POST', body: { identifier: user.username, pin: user.safePin } });
    if (pin.status !== 200) throw new Error('verify-pin failed ' + pin.status);
    console.log('✓ SECRET-mode token received');

    const gifs = await req('/api/chat/gifs?q=funny%20cat&limit=4', { token: pin.data.token });
    console.log('✓ /api/chat/gifs ->', gifs.status);
    console.log('  enabled:', gifs.data?.enabled);
    console.log('  provider:', gifs.data?.provider);
    console.log('  items:', gifs.data?.items?.length ?? 'n/a');
    if (gifs.data?.error) console.log('  error:', gifs.data.error);
    if (gifs.data?.items?.length) {
      const first = gifs.data.items[0];
      console.log('  first:', JSON.stringify({
        id: first.id,
        preview: first.preview?.slice(0, 70),
        url: first.url?.slice(0, 70),
        width: first.width,
        height: first.height,
      }));
    }

    const trending = await req('/api/chat/gifs?limit=2', { token: pin.data.token });
    console.log('✓ trending (no query) ->', trending.status, 'items:', trending.data?.items?.length ?? 'n/a');
  } catch (e) {
    console.log('❌ check failed:', e.message);
  } finally {
    if (userId) {
      const del = await req(`/api/auth/delete-account?userId=${userId}`, { method: 'DELETE' }).catch(() => null);
      // There may be no such endpoint; clean the DB directly instead.
      try {
        require('dotenv').config();
        const run = async () => {
          await require('../config/db.js')();
          const { User, PrivateChat, Message } = require('../models');
          const chats = await PrivateChat.find({ participants: userId }).select('_id');
          if (chats.length) await Message.deleteMany({ chatId: { $in: chats.map((c) => c._id) } });
          await PrivateChat.deleteMany({ participants: userId });
          const res = await User.deleteOne({ _id: userId });
          console.log('✓ temp user cleaned up:', res.deletedCount === 1);
          process.exit(0);
        };
        run();
        return;
      } catch (err) {
        console.log('! cleanup note:', err.message);
      }
    }
    process.exit(0);
  }
})();