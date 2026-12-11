/**
 * Voice / video call signalling tests:
 *   invite -> offer -> answer -> ice -> status, state machine, authorization,
 *   the polling fallback, the SSE signal pump (cross-node path) and /calls/ice.
 *
 * Run with: node test/call_signalling_test.js
 * Creates two throw-away @safeblog.test users and deletes them (and every
 * call / signal they produced) at the end.
 */
const http = require('http');
const app = require('../api/index');
const { User, CallLog, CallSignal } = require('../models');
const callService = require('../services/callService');

async function runTests() {
  console.log('====================================================');
  console.log('   Call Signalling Test Suite                         ');
  console.log('====================================================\n');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const fetchJson = async (path, options = {}) => {
    const { headers = {}, ...rest } = options;
    const res = await fetch(`${baseUrl}${path}`, {
      ...rest,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };
  const auth = (t) => ({ Authorization: `Bearer ${t}` });
  const post = (t, path, body) =>
    fetchJson(path, { method: 'POST', headers: auth(t), body: JSON.stringify(body || {}) });
  const patch = (t, path, body) =>
    fetchJson(path, { method: 'PATCH', headers: auth(t), body: JSON.stringify(body || {}) });
  const get = (t, path) => fetchJson(path, { headers: auth(t) });
  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };

  const ts = Date.now();
  const created = [];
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
    created.push(reg.data.user.id);
    const login = await fetchJson('/api/auth/verify-pin', {
      method: 'POST',
      body: JSON.stringify({ identifier: reg.data.user.username, pin: safePin }),
    });
    assert(login.data.token, `login ${name} failed`);
    return { user: reg.data.user, token: login.data.token };
  };

  try {
    const A = await register('call_alice', '9999');
    const B = await register('call_bob', '8888');

    // ------------------------------------------------------------ invite
    console.log('[Test 1] Placing a call writes an invite signal for the callee…');
    const placed = await post(A.token, '/api/chat/calls', {
      calleeId: B.user.id,
      type: 'video',
    });
    assert(placed.status === 201, `call create failed (${placed.status})`);
    const callId = placed.data.call.id;
    assert(placed.data.call.type === 'video', 'type not stored');
    assert(placed.data.ringTimeoutSeconds === 45, 'ring timeout missing');

    const since = new Date(Date.now() - 60000).toISOString();
    let sigs = await get(B.token, `/api/chat/calls/signals?since=${encodeURIComponent(since)}`);
    const invite = sigs.data.signals.find((s) => s.kind === 'invite');
    assert(invite, 'callee got no invite signal');
    assert(invite.payload.direction === 'incoming', 'invite should be incoming for callee');
    assert(invite.payload.otherName === 'call_alice', 'invite should carry caller name');
    const callerGotInvite = (
      await get(A.token, `/api/chat/calls/signals?since=${encodeURIComponent(since)}`)
    ).data.signals.some((s) => s.kind === 'invite');
    assert(!callerGotInvite, 'caller must not receive their own invite');

    const pending = await get(B.token, '/api/chat/calls/pending');
    assert(pending.data.calls.length === 1, 'pending call missing');
    assert(pending.data.calls[0].id === callId, 'pending call id wrong');
    console.log('✓ Invite delivered only to the callee, pending call listed\n');

    // ------------------------------------------------- authorization
    console.log('[Test 2] Signal relay authorization…');
    let r = await post(B.token, `/api/chat/calls/${callId}/signal`, {
      kind: 'offer',
      payload: { sdp: 'x', type: 'offer' },
    });
    assert(r.status === 403, `callee must not send offer (${r.status})`);
    r = await post(A.token, `/api/chat/calls/${callId}/signal`, {
      kind: 'answer',
      payload: { sdp: 'x', type: 'answer' },
    });
    assert(r.status === 403, `caller must not send answer (${r.status})`);
    r = await post(A.token, `/api/chat/calls/${callId}/signal`, { kind: 'bogus' });
    assert(r.status === 400, 'bad kind must be rejected');
    const outsider = await register('call_eve', '7777');
    r = await post(outsider.token, `/api/chat/calls/${callId}/signal`, {
      kind: 'ice',
      payload: [],
    });
    assert(r.status === 403, 'outsider must be rejected');
    r = await patch(outsider.token, `/api/chat/calls/${callId}`, { status: 'ended' });
    assert(r.status === 403, 'outsider must not end the call');
    r = await post(A.token, `/api/chat/calls/${callId}/signal`, {
      kind: 'offer',
      payload: { big: 'x'.repeat(70 * 1024) },
    });
    assert(r.status === 413, 'oversized signal must be rejected');
    console.log('✓ Role / participant / size checks hold\n');

    // ------------------------------------------------- offer/answer/ice
    console.log('[Test 3] Offer -> accept -> answer -> ICE relay…');
    r = await post(A.token, `/api/chat/calls/${callId}/signal`, {
      kind: 'offer',
      payload: { sdp: 'v=0 offer', type: 'offer' },
    });
    assert(r.status === 200, 'offer failed');

    r = await patch(A.token, `/api/chat/calls/${callId}`, { status: 'accepted' });
    assert(r.status === 403, 'caller must not accept');
    r = await patch(B.token, `/api/chat/calls/${callId}`, { status: 'accepted' });
    assert(r.data.call.status === 'accepted', 'accept failed');

    r = await post(B.token, `/api/chat/calls/${callId}/signal`, {
      kind: 'answer',
      payload: { sdp: 'v=0 answer', type: 'answer' },
    });
    assert(r.status === 200, 'answer failed');
    await post(A.token, `/api/chat/calls/${callId}/signal`, {
      kind: 'ice',
      payload: [{ candidate: 'c1', sdpMid: '0', sdpMLineIndex: 0 }],
    });

    sigs = await get(B.token, `/api/chat/calls/signals?since=${encodeURIComponent(since)}`);
    assert(sigs.data.signals.some((s) => s.kind === 'offer' && s.payload.sdp === 'v=0 offer'), 'B missing offer');
    assert(sigs.data.signals.some((s) => s.kind === 'ice' && s.payload[0].candidate === 'c1'), 'B missing ICE');
    const aSigs = await get(A.token, `/api/chat/calls/signals?since=${encodeURIComponent(since)}`);
    assert(aSigs.data.signals.some((s) => s.kind === 'answer'), 'A missing answer');
    const accStatus = aSigs.data.signals.find((s) => s.kind === 'status' && s.payload.status === 'accepted');
    assert(accStatus, 'A missing accepted status signal');
    const kinds = sigs.data.signals.map((s) => s.kind);
    assert(kinds.indexOf('invite') < kinds.indexOf('offer'), 'signals not ordered by time');
    console.log('✓ Offer / answer / ICE / status reach the right phone, in order\n');

    // ------------------------------------------------- SSE pump
    console.log('[Test 4] SSE pump delivers cross-node signals once (DB poll)…');
    const got = [];
    const pump = callService.createSignalPump(A.user.id, (event, data) =>
      got.push({ event, data })
    );
    await new Promise((res) => setTimeout(res, 20));
    await post(B.token, `/api/chat/calls/${callId}/signal`, {
      kind: 'ice',
      payload: [{ candidate: 'c2', sdpMid: '0', sdpMLineIndex: 0 }],
    });
    await pump.poll();
    await pump.poll();
    const iceEvents = got.filter((g) => g.event === 'call_signal' && g.data.kind === 'ice');
    assert(iceEvents.length === 1, `expected 1 ICE event, got ${iceEvents.length}`);
    // Same-node instant path for the same signal must not duplicate it.
    pump.onSignal(iceEvents[0].data);
    assert(
      got.filter((g) => g.data.kind === 'ice').length === 1,
      'same-node push duplicated a polled signal'
    );
    pump.onSignal({ ...iceEvents[0].data, id: 'zzz', toUserId: String(B.user.id) });
    assert(!got.some((g) => g.data.id === 'zzz'), 'pump leaked a signal meant for someone else');
    console.log('✓ Pump polls once, dedupes, filters by user\n');

    // ------------------------------------------------- end + terminal
    console.log('[Test 5] Hang up is final and idempotent…');
    r = await patch(A.token, `/api/chat/calls/${callId}`, { status: 'ended', durationSeconds: 12 });
    assert(r.data.call.status === 'ended', 'end failed');
    assert(r.data.call.durationSeconds >= 12, 'duration not stored');
    const statusCount = async () =>
      CallSignal.countDocuments({ callId, kind: 'status', toUserId: B.user.id });
    const before = await statusCount();
    r = await patch(B.token, `/api/chat/calls/${callId}`, { status: 'ended' });
    assert(r.status === 200 && r.data.call.status === 'ended', 'second end must be a no-op');
    r = await patch(B.token, `/api/chat/calls/${callId}`, { status: 'accepted' });
    assert(r.data.call.status === 'ended', 'ended call must not be re-accepted');
    assert((await statusCount()) === before, 'duplicate hang-up spammed status signals');
    r = await post(A.token, `/api/chat/calls/${callId}/signal`, { kind: 'ice', payload: [] });
    assert(r.status === 409, 'signalling on a finished call must 409');
    console.log('✓ Terminal state sticks, no duplicate notifications\n');

    // ------------------------------------------------- ringing outcomes
    console.log('[Test 6] Cancel while ringing = missed for the callee; decline; timeout…');
    let c1 = await post(A.token, '/api/chat/calls', { calleeId: B.user.id });
    r = await patch(A.token, `/api/chat/calls/${c1.data.call.id}`, { status: 'ended' });
    assert(r.data.call.status === 'missed', `caller cancel should be missed (${r.data.call.status})`);
    let bView = await get(B.token, '/api/chat/calls');
    assert(
      bView.data.calls.find((c) => c.id === c1.data.call.id).status === 'missed',
      'callee should see a missed call'
    );

    c1 = await post(A.token, '/api/chat/calls', { calleeId: B.user.id });
    r = await patch(B.token, `/api/chat/calls/${c1.data.call.id}`, { status: 'declined' });
    assert(r.data.call.status === 'declined', 'decline failed');

    // Server-side expiry of an unanswered call.
    c1 = await post(A.token, '/api/chat/calls', { calleeId: B.user.id });
    // createdAt is immutable in mongoose, so age the row via the raw driver.
    await CallLog.collection.updateOne(
      { _id: new (require('mongoose').Types.ObjectId)(c1.data.call.id) },
      { $set: { createdAt: new Date(Date.now() - 5 * 60 * 1000) } }
    );
    bView = await get(B.token, '/api/chat/calls');
    assert(
      bView.data.calls.find((c) => c.id === c1.data.call.id).status === 'missed',
      'stale ringing call should expire to missed'
    );
    const pend = await get(B.token, '/api/chat/calls/pending');
    assert(pend.data.calls.length === 0, 'stale call must not be pending');

    // A new call cancels the caller's previous ringing one.
    const first = await post(A.token, '/api/chat/calls', { calleeId: B.user.id });
    const second = await post(A.token, '/api/chat/calls', { calleeId: B.user.id });
    const firstNow = await CallLog.findById(first.data.call.id).lean();
    assert(firstNow.status === 'missed', 'previous ringing call should be superseded');
    assert(second.status === 201, 'second call failed');
    console.log('✓ Missed / declined / expired / superseded handled\n');

    // ------------------------------------------------- ICE config
    console.log('[Test 7] ICE servers endpoint…');
    const ice = await get(A.token, '/api/chat/calls/ice');
    assert(ice.status === 200, 'ice endpoint failed');
    assert(Array.isArray(ice.data.iceServers) && ice.data.iceServers.length >= 1, 'no ICE servers');
    assert(
      JSON.stringify(ice.data.iceServers).includes('stun:'),
      'STUN missing from ICE servers'
    );
    const noAuth = await fetchJson('/api/chat/calls/ice');
    assert(noAuth.status === 401, 'ICE endpoint must require auth');
    console.log(`✓ ICE servers served (TURN configured: ${ice.data.hasTurn})\n`);

    // ------------------------------------------------- bot / self
    console.log('[Test 8] Invalid callees…');
    r = await post(A.token, '/api/chat/calls', { calleeId: A.user.id });
    assert(r.status === 400, 'calling yourself must fail');
    r = await post(A.token, '/api/chat/calls', { calleeId: 'nope' });
    assert(r.status === 400, 'bad id must fail');
    console.log('✓ Self / malformed callee rejected\n');

    console.log('====================================================');
    console.log('   All Call Signalling Tests PASSED!                  ');
    console.log('====================================================');
  } finally {
    try {
      await CallSignal.deleteMany({
        $or: [{ fromUserId: { $in: created } }, { toUserId: { $in: created } }],
      });
      await CallLog.deleteMany({
        $or: [{ callerId: { $in: created } }, { calleeId: { $in: created } }],
      });
      await User.deleteMany({ _id: { $in: created } });
    } catch (e) {
      console.error('cleanup failed:', e.message);
    }
    server.close();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ Call Signalling Tests Failed:', err);
    process.exit(1);
  });
