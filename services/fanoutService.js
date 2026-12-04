/**
 * Cross-node SSE fan-out.
 *
 * Every backend deployment runs in its own Cloudflare Durable Object with its
 * own in-memory SSE client registry (services/sseService.js). A message sent
 * through node A is broadcast to A's local SSE clients in 0ms, but a receiver
 * whose stream is connected to node B used to wait for B's MongoDB poll tick.
 *
 * After a successful send, the sending node forwards the serialized message to
 * every other configured node (BACKEND_NODES). Each receiving node re-broadcasts
 * it through its LOCAL sseService — the stream handlers already registered on
 * that node deliver it to the recipient's device instantly.
 *
 * Safety:
 *  - returns null when no nodes are configured (single-node deployments: the
 *    in-DO push + 300ms DB poll already cover delivery, nothing is scheduled).
 *  - skips payloads larger than FANOUT_MAX_PAYLOAD_BYTES (media messages carry
 *    multi-MB base64 URIs); those still arrive via the fast DB poll.
 *  - every request has a hard timeout and all failures are swallowed — a node
 *    that is down simply falls back to the DB poll.
 */

const FANOUT_TIMEOUT_MS = 2000;
const FANOUT_MAX_PAYLOAD_BYTES = 512 * 1024;

/** Backend node base URLs from BACKEND_NODES ("https://a.workers.dev,https://b.workers.dev"). */
function configuredNodes() {
  const raw = process.env.BACKEND_NODES || '';
  if (!raw.trim()) return [];
  return raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => /^https?:\/\//i.test(s));
}

function fanoutSecret() {
  return process.env.FANOUT_SECRET || process.env.JWT_SECRET || '';
}

function serializePayload(message, participantIds) {
  const plain =
    typeof message?.toJSON === 'function' ? message.toJSON() : message;
  return JSON.stringify({
    message: plain,
    participantIds: (participantIds || []).map((p) => p.toString()),
  });
}

/**
 * Push a freshly created message to every other backend node's local SSE
 * clients. Returns null when there is nothing to do, otherwise the promise of
 * all push attempts (callers should hand it to req.waitUntil when available).
 */
function fanoutNewMessage(message, participantIds) {
  const nodes = configuredNodes();
  if (nodes.length === 0) return null;

  const secret = fanoutSecret();
  if (!secret) return null; // refuse to relay without a shared secret

  let body;
  try {
    body = serializePayload(message, participantIds);
  } catch (_) {
    return null;
  }
  if (!body || body.length > FANOUT_MAX_PAYLOAD_BYTES) return null;

  return Promise.all(
    nodes.map(async (baseUrl) => {
      try {
        await fetch(`${baseUrl}/api/internal/fanout-message`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-fanout-secret': secret,
          },
          body,
          signal:
            typeof AbortSignal !== 'undefined' && AbortSignal.timeout
              ? AbortSignal.timeout(FANOUT_TIMEOUT_MS)
              : undefined,
        });
      } catch (_) {
        // Unreachable/rate-limited node: the 300ms DB poll on that node still
        // delivers the message, so failing silently is safe.
      }
    })
  );
}

module.exports = { fanoutNewMessage, configuredNodes };