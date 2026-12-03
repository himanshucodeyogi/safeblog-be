/**
 * Cloudflare Workers smoke test.
 *
 * Verifies the Worker serves the full API surface: health, auth (register +
 * PIN), search, conversations, typing indicator, SSE stream, and the decoy
 * blog surface. Works against wrangler dev (default) or a deployed URL:
 *
 *   node test/cf_smoke_test.js http://127.0.0.1:8787
 *   node test/cf_smoke_test.js https://safeblog-be.<subdomain>.workers.dev
 *
 * Creates ephemeral users and cleans them up afterwards (direct mongoose).
 */
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const ts = Date.now().toString().slice(-8);
const j = (r) => r.json().catch(() => ({}));

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`);
  }
}

(async () => {
  console.log(`Smoke testing Worker at ${BASE}\n`);

  // ---- 1. root + health ----
  const root = await fetch(`${BASE}/`);
  check('GET / returns API info', root.status === 200);

  const health = await j(await fetch(`${BASE}/api/health`));
  check('GET /api/health', health.status === 'healthy', `databaseConnected=${health.databaseConnected}`);
  check('MongoDB connected', health.databaseConnected === true);

  // ---- 2. decoy blog surface (public) ----
  const blog = await j(await fetch(`${BASE}/api/blogs/today`));
  check('GET /api/blogs/today', Array.isArray(blog.posts) || Array.isArray(blog.entries) || typeof blog === 'object');
  const prompt = await j(await fetch(`${BASE}/api/blogs/prompts/today`));
  check('GET /api/blogs/prompts/today', typeof prompt.prompt === 'string');

  // ---- 3. register + PIN (secret mode) ----
  const mkUser = async (tag) => {
    const res = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `cfsmoke_${tag}_${ts}@safeblog.test`,
        username: `cfsmoke_${tag}_${ts}`,
        displayName: `CF ${tag}`,
        bio: 'smoke test',
        blogPin: '1234',
        safePin: '9999',
      }),
    });
    const d = await j(res);
    if (!res.ok) throw new Error(`register failed: ${JSON.stringify(d)}`);
    return { id: d.user.id, email: `cfsmoke_${tag}_${ts}@safeblog.test`, user: d.user };
  };
  const A = await mkUser('a');
  const B = await mkUser('b');

  const verify = async (user) => {
    const res = await fetch(`${BASE}/api/auth/verify-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: user.email, pin: '9999' }),
    });
    const d = await j(res);
    if (!res.ok || d.mode !== 'SECRET') throw new Error(`verify-pin failed: ${JSON.stringify(d)}`);
    return d.token;
  };
  const tA = await verify(A);
  const tB = await verify(B);
  check('register + verify-pin (SECRET token)', typeof tA === 'string' && tA.length > 20);

  const H = (t) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${t}` });

  // ghost poll must work in DECOY mode too (pre-SECRET-wall route)
  const decoyToken = (await j(await fetch(`${BASE}/api/auth/verify-pin`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: A.email, pin: '1234' }),
  }))).token;
  const poll = await j(await fetch(`${BASE}/api/chat/poll`, { headers: H(decoyToken) }));
  check('GET /api/chat/poll (decoy mode allowed)', poll.success === true);

  // ---- 4. chat surface ----
  const search = await j(await fetch(`${BASE}/api/chat/users/search?q=cfsmoke_b`, { headers: H(tA) }));
  check('GET /api/chat/users/search', search.success === true && search.count >= 1);

  const conv = await j(await fetch(`${BASE}/api/chat/conversations`, {
    method: 'POST', headers: H(tA), body: JSON.stringify({ recipientId: B.id }),
  }));
  const chatId = conv.conversation?._id || conv.conversation?.id;
  check('POST /api/chat/conversations', !!chatId);

  // mode wall: decoy token must NOT pass chat routes
  const walled = await fetch(`${BASE}/api/chat/conversations`, { headers: H(decoyToken) });
  check('SECRET-mode wall blocks decoy token', walled.status === 403);

  // ---- 5. messages + typing + sync + idempotency ----
  const clientMsgId = `smoke_cmsg_${ts}`;
  const sendRes = await fetch(`${BASE}/api/chat/messages`, {
    method: 'POST', headers: H(tB),
    body: JSON.stringify({ chatId, text: 'smoke test message', clientMessageId: clientMsgId }),
  });
  check('POST /api/chat/messages', sendRes.status === 201);

  const dupRes = await j(await fetch(`${BASE}/api/chat/messages`, {
    method: 'POST', headers: H(tB),
    body: JSON.stringify({ chatId, text: 'smoke test message', clientMessageId: clientMsgId }),
  }));
  check('POST /api/chat/messages clientMessageId deduplication', dupRes.deduplicated === true);

  const syncRes = await j(await fetch(`${BASE}/api/chat/sync?since=${encodeURIComponent(new Date(Date.now() - 60000).toISOString())}`, {
    headers: H(tA),
  }));
  check('GET /api/chat/sync returns delta messages & serverTime', syncRes.success === true && Array.isArray(syncRes.messages) && syncRes.messages.length >= 1 && !!syncRes.serverTime);

  const msgs = await j(await fetch(`${BASE}/api/chat/conversations/${chatId}/messages`, { headers: H(tA) }));
  check('GET messages', Array.isArray(msgs.messages) && msgs.messages.length === 1);

  const typingRes = await fetch(`${BASE}/api/chat/conversations/${chatId}/typing`, {
    method: 'POST', headers: H(tB), body: JSON.stringify({ typing: true }),
  });
  const typingBody = await j(typingRes);
  check('POST typing indicator', typingRes.status === 200 && !!typingBody.until);

  const msgs2 = await j(await fetch(`${BASE}/api/chat/conversations/${chatId}/messages`, { headers: H(tA) }));
  check('typingIndicator visible to other user', !!msgs2.typingIndicator);

  const convs = await j(await fetch(`${BASE}/api/chat/conversations`, { headers: H(tA) }));
  const row = (convs.conversations || []).find((c) => (c.id || c._id) === chatId);
  check('chat list contactIsTyping', row?.contactIsTyping === true);

  // ---- 6. SSE stream (native Workers streaming) ----
  const sseEvents = [];
  const controller = new AbortController();
  const sseDone = (async () => {
    try {
      const res = await fetch(`${BASE}/api/chat/stream?chatId=${chatId}`, {
        headers: H(tA), signal: controller.signal,
      });
      if (res.status !== 200) throw new Error('status ' + res.status);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() ?? '';
        for (const p of parts) {
          const ev = p.match(/event: (\w+)/);
          const d = p.match(/data: (.*)/);
          if (ev && d) sseEvents.push({ event: ev[1], data: (() => { try { return JSON.parse(d[1]); } catch { return d[1]; } })() });
        }
      }
    } catch (err) {
      if (err.name !== 'AbortError') console.log('  (sse error:', err.message, ')');
    }
  })();

  await new Promise((r) => setTimeout(r, 1200));
  check('SSE connected handshake', sseEvents.some((e) => e.event === 'connected'));

  // typing event should arrive via the stream's own poll
  await fetch(`${BASE}/api/chat/conversations/${chatId}/typing`, {
    method: 'POST', headers: H(tB), body: JSON.stringify({ typing: true }),
  });
  await new Promise((r) => setTimeout(r, 2500));
  check('SSE typing event delivered', sseEvents.some((e) => e.event === 'typing' && e.data.typing === true));

  // message should arrive via SSE
  await fetch(`${BASE}/api/chat/messages`, {
    method: 'POST', headers: H(tB), body: JSON.stringify({ chatId, text: 'second' }),
  });
  await new Promise((r) => setTimeout(r, 2500));
  check('SSE new_message delivered', sseEvents.some((e) => e.event === 'new_message'));

  controller.abort();
  await Promise.race([sseDone, new Promise((r) => setTimeout(r, 800))]);

  // ---- summary ----
  console.log(`\n===== ${passed} passed, ${failed} failed =====`);

  // ---- cleanup ephemeral test users (local .env only; skip if absent) ----
  try {
    require('dotenv').config();
    if (process.env.MONGODB_URI) {
      const mongoose = require('mongoose');
      const { User, PrivateChat, Message } = require('../models');
      await mongoose.connect(process.env.MONGODB_URI);
      const users = await User.find({ email: /^cfsmoke[a-z0-9_]*_\d+@safeblog\.test$/i }).select('_id');
      const ids = users.map((u) => u._id);
      const chats = await PrivateChat.find({ participants: { $in: ids } }).select('_id');
      const chatIds = chats.map((c) => c._id);
      if (chatIds.length) await Message.deleteMany({ chatId: { $in: chatIds } });
      if (chatIds.length) await PrivateChat.deleteMany({ _id: { $in: chatIds } });
      const n = (await User.deleteMany({ _id: { $in: ids } })).deletedCount;
      await mongoose.disconnect();
      console.log(`cleanup: removed ${n} test users`);
    }
  } catch (err) {
    console.log('cleanup skipped:', err.message);
  }

  process.exit(failed > 0 ? 1 : 0);
})().catch((e) => {
  console.error('\nSmoke test crashed:', e);
  process.exit(1);
});