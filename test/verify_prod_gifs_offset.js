/**
 * One-off production check: does the deployed backend serve paged GIFs now?
 * Creates a single throwaway user, asks for two consecutive pages of the same
 * query, deletes the user again.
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
    email: `gifpage_${stamp}@t.io`,
    username: `gifpage${stamp}`,
    displayName: 'Gif Page Check',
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

    const page1 = await req('/api/chat/gifs?q=funny%20cat&limit=4', { token: pin.data.token });
    const page2 = await req('/api/chat/gifs?q=funny%20cat&limit=4&offset=4', { token: pin.data.token });

    for (const [name, r] of [['page1', page1], ['page2', page2]]) {
      console.log(`✓ ${name} ->`, r.status, 'items:', r.data?.items?.length ?? 'n/a', 'nextOffset:', r.data?.nextOffset ?? 'n/a');
      if (r.data?.error) console.log('  error:', r.data.error);
    }

    const ids1 = (page1.data?.items || []).map((g) => g.id);
    const ids2 = (page2.data?.items || []).map((g) => g.id);
    console.log('  page1 ids:', ids1.join(', '));
    console.log('  page2 ids:', ids2.join(', '));
    const distinct = ids2.every((id) => !ids1.includes(id));
    console.log(distinct ? '✓ page 2 is a NEW page of GIFs' : '❌ page 2 repeats page 1');

    // An offset past the end must answer an empty page with nextOffset null.
    const far = await req('/api/chat/gifs?q=funny%20cat&limit=4&offset=4000', { token: pin.data.token });
    console.log('✓ offset 4000 -> items:', far.data?.items?.length ?? 'n/a', 'nextOffset:', far.data?.nextOffset ?? 'n/a');
  } catch (e) {
    console.log('❌ check failed:', e.message);
  } finally {
    if (userId) {
      const run = async () => {
        await require('../config/db.js')();
        const { User } = require('../models');
        const res = await User.deleteOne({ _id: userId });
        console.log('✓ temp user cleaned up:', res.deletedCount === 1);
        process.exit(0);
      };
      run().catch((err) => {
        console.log('! cleanup note:', err.message);
        process.exit(0);
      });
    } else {
      process.exit(0);
    }
  }
})();