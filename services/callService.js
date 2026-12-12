/**
 * Voice / video call plumbing shared by the controller and the SSE streams:
 *   - writing + broadcasting WebRTC signalling messages (CallSignal)
 *   - ICE (STUN / TURN) server configuration handed to the phones
 *   - constants for how long a call may ring
 */

const { CallSignal } = require('../models');
const sseService = require('./sseService');

/** A call that has not been answered for this long counts as missed. */
const RING_TIMEOUT_MS = 45 * 1000;
/** Server-side grace on top of the client's own ring timer. */
const RING_TIMEOUT_GRACE_MS = 15 * 1000;

function toPlainSignal(doc) {
  const d = doc && typeof doc.toObject === 'function' ? doc.toObject() : doc;
  return {
    id: String(d._id),
    callId: String(d.callId),
    fromUserId: String(d.fromUserId),
    toUserId: String(d.toUserId),
    kind: d.kind,
    payload: d.payload === undefined ? null : d.payload,
    createdAt: d.createdAt ? new Date(d.createdAt).toISOString() : new Date().toISOString(),
  };
}

/**
 * Persist a signalling message for [toUserId] and push it instantly to any
 * SSE stream of that user living on THIS node. Streams on other nodes pick it
 * up from MongoDB within one poll tick.
 */
async function pushSignal({ callId, fromUserId, toUserId, kind, payload = null }) {
  const doc = await CallSignal.create({
    callId,
    fromUserId,
    toUserId,
    kind,
    payload,
  });
  const plain = toPlainSignal(doc);
  try {
    sseService.emit('call_signal', plain);
  } catch (_) {}
  return plain;
}

/**
 * ICE servers for RTCPeerConnection.
 *
 * Always includes public STUN. TURN (needed when both phones sit behind
 * symmetric NAT / carrier-grade NAT, i.e. most mobile data) is added from
 * whichever of these is configured:
 *   1. Cloudflare Realtime TURN: CF_TURN_KEY_ID + CF_TURN_API_TOKEN
 *      (short-lived credentials are minted per request)
 *   2. Any static TURN provider (Metered, coturn, Twilio NTS ...):
 *      TURN_URLS (comma separated) + TURN_USERNAME + TURN_CREDENTIAL
 */
async function getIceServers() {
  const servers = [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] },
  ];
  let hasTurn = false;

  const keyId = process.env.CF_TURN_KEY_ID;
  const apiToken = process.env.CF_TURN_API_TOKEN;
  if (keyId && apiToken) {
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(
          keyId
        )}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: 6 * 60 * 60 }),
          signal:
            typeof AbortSignal !== 'undefined' && AbortSignal.timeout
              ? AbortSignal.timeout(4000)
              : undefined,
        }
      );
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data.iceServers)
          ? data.iceServers
          : data.iceServers
            ? [data.iceServers]
            : [];
        for (const s of list) {
          if (s && s.urls) {
            servers.push(s);
            if (s.username) hasTurn = true;
          }
        }
      } else {
        console.error('[CallService] Cloudflare TURN credential request failed:', res.status);
      }
    } catch (err) {
      console.error('[CallService] Cloudflare TURN error:', err.message);
    }
  }

  const staticUrls = (process.env.TURN_URLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (staticUrls.length && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    servers.push({
      urls: staticUrls,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
    hasTurn = true;
  }

  return { iceServers: servers, hasTurn };
}

/**
 * Per-SSE-connection delivery of call signals, shared by the Workers stream
 * (api/sse-handler.js) and the Express/Node stream (chatController).
 *
 *   onSignal(sig) - same-node instant push (wire to sseService 'call_signal')
 *   poll()        - cross-node safety net reading MongoDB; call it from the
 *                   stream's periodic tick
 *
 * Both paths feed the same dedupe map, so a signal reaches the phone once.
 */
function createSignalPump(userId, send) {
  const uid = String(userId);
  const delivered = new Map(); // signal id -> delivered at (ms)
  let lastAt = Date.now();
  const OVERLAP_MS = 5000;

  function deliver(sig) {
    if (delivered.has(sig.id)) return;
    delivered.set(sig.id, Date.now());
    if (delivered.size > 300) {
      const cutoff = Date.now() - 60 * 1000;
      for (const [id, at] of delivered) if (at < cutoff) delivered.delete(id);
    }
    send('call_signal', sig);
  }

  return {
    onSignal(sig) {
      if (!sig || sig.toUserId !== uid) return;
      deliver(sig);
    },
    async poll() {
      const queryStart = Date.now();
      const docs = await CallSignal.find({
        toUserId: uid,
        createdAt: { $gt: new Date(lastAt - OVERLAP_MS) },
      })
        .sort({ createdAt: 1 })
        .limit(200)
        .lean();
      for (const d of docs) deliver(toPlainSignal(d));
      lastAt = queryStart;
    },
  };
}

module.exports = {
  createSignalPump,
  RING_TIMEOUT_MS,
  RING_TIMEOUT_GRACE_MS,
  toPlainSignal,
  pushSignal,
  getIceServers,
};
