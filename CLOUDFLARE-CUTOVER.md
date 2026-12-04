# Vercel → Cloudflare Workers cutover

## Architecture (important)

The backend runs inside a **Durable Object** (`SafeBlogDO`), not as a plain
Worker. Why: **Workers cannot reuse I/O objects across requests** — every
request gets its own I/O context and sockets/DB connections created in it are
torn down when it ends. A cached mongoose connection therefore cannot work in
a plain Worker (the driver's pooled sockets + background monitors die with the
first request and every later query hangs — verified locally).

Cloudflare's documented pattern for MongoDB on Workers: keep the client inside
a Durable Object, where the connection **persists between requests**
(~35 ms warm queries vs ~300 ms per-request connections, and no Atlas
connection churn). So:

```
Client → Worker (api/worker.js, thin router) → SafeBlogDO (api/app-do.js)
                                                   ├─ Hono app (same routes/controllers)
                                                   ├─ native SSE stream (api/sse-handler.js)
                                                   └─ ONE mongoose connection (isolate-lifetime)
```

The Worker receives traffic and forwards every request to a single DO instance
named "safeblog". For this app's scale (stealth chat between two phones) one
instance is plenty and behaves like a small always-warm Node process.

## What changed (code, done and verified locally)

| Concern | Vercel (before) | Cloudflare (now) |
|---|---|---|
| Runtime | Express on Node serverless | Hono inside a Durable Object |
| Routing | Express (`routes/*.js`) | Hono mirror (`api/hono-app.js`) — same paths, middleware, order; **same controllers** (adapted by `api/express-compat.js`) |
| SSE `/api/chat/stream` | Node http stream + in-memory EventEmitter + 1s db-sync | Native `ReadableStream` (`api/sse-handler.js`) + 300ms db-sync (staggered secondary queries) |
| FCM push | `firebase-admin` (Node only) | WebCrypto service-JWT + FCM v1 REST (`services/fcm-http.js`); firebase-admin still used when running on Node |
| Google auth | `google-auth-library` | Same, lazily loaded; auto-falls back to Google tokeninfo REST on Workers |
| MongoDB | mongoose (pooled) | Same mongoose **inside the DO**; aliased to the Node entry (`browser` field is a driver-less stub) |

The Express app (`api/index.js`) is untouched — Vercel keeps working until
you retire it.

## Instant messaging across the multi-account pool (v11)

Round-robin routing put the sender's REST call and the receiver's SSE stream
on different accounts ~5/6 of the time, and an in-DO broadcast only reaches
clients connected to that same DO — so cross-node messages waited for the
DB poll, and send requests whose worker was cold/rate-limited burned the full
retry timeout (the intermittent 3-4s sends). Four changes fix this:

1. **Cross-node fan-out** (`services/fanoutService.js` → `POST /api/internal/fanout-message`):
   right after a message is persisted, the sending node forwards it to every
   other node in `BACKEND_NODES`; each node re-broadcasts through its local
   `sseService`, delivering to its own SSE clients in 0ms. Requires the
   same `JWT_SECRET` on every account (already true) and `BACKEND_NODES` set
   to the comma-separated list of **all** worker URLs on every account.
   Oversized base64 media payloads are skipped (the DB poll covers them).
2. **Sticky client routing** (`mobile/lib/services/backend_pool.dart`): REST +
   SSE now share one healthy server while it works, so both land in one DO
   (warm TLS + warm mongoose); a new sticky is chosen only on failure.
3. **Atomic send path** (`chatController.sendMessage`): one
   `PrivateChat.updateOne` (`$set` + `$inc` on the recipient's `unreadCounts`
   entry) instead of a read-modify-write document save — fast, and no
   VersionError when both participants write the chat concurrently.
4. **Client failover budget**: text sends use a 5s timeout and at most 2
   attempts (was 15s × up to 6 servers); `clientMessageId` idempotency keeps
   retries duplicate-free.

Deploy order: set `BACKEND_NODES` (and optionally `FANOUT_SECRET`) on every
account, then `wrangler deploy` per account — the DO instance name bump
(`safeblog-app-v11`) is what actually swaps in the new code.

## Files added

- `wrangler.toml` — Worker + DO config (nodejs_compat_v2, mongoose alias, migration)
- `api/worker.js` — entry: forwards to the `safeblog` DO
- `api/app-do.js` — the DO: runs Hono + SSE + mongoose
- `api/db-global.js` — lazy, isolate-cached mongoose connection
- `api/hono-app.js` — routes mirrored from `routes/*.js`
- `api/express-compat.js` — Express req/res → Hono adapter (controllers unchanged)
- `api/sse-handler.js` — Workers-native SSE stream
- `services/firebase-account.js` — shared service-account loader
- `services/fcm-http.js` — FCM v1 REST sender (WebCrypto)
- `test/cf_smoke_test.js` — full API + SSE smoke test (self-cleaning)
- `cleanup_testusers.js` — removes leftover test users
- `deploy-cf-secrets.ps1` — one-shot secret upload + deploy

## Local verification (run 4× — all green)

```
npx wrangler dev          # boots with .dev.vars secrets + local DO
node test/cf_smoke_test.js http://127.0.0.1:8787
```

Result: **18/18 passed, four consecutive runs** — health, MongoDB (connection
persisting across requests), blog surface, register/PIN, chat
search/conversations/messages, SECRET-mode wall, typing indicator, and SSE
(connected + typing + new_message events, clean teardown on client abort).

## Deploy steps

```powershell
# 1. Log in to Cloudflare (opens browser)
npx wrangler login

# 2. Upload secrets from .env + deploy (runs the v1 DO migration too)
.\deploy-cf-secrets.ps1

# 3. Verify production
node test/cf_smoke_test.js https://safeblog-be.<your-subdomain>.workers.dev
```

## After a green production smoke test

1. Update `productionUrl` in `mobile/lib/config/api_config.dart`
2. Rebuild the APK (`flutter build apk --release`)
3. Once the new APK is on both phones, delete the Vercel project
   (or leave it as a fallback — it still works)

## Rollback

- The APK still carries the Vercel URL until rebuilt; reverting
  `api_config.dart` instantly switches back.

## Deployed (live)

- **URL:** https://safeblog-be.wearepartnerha.workers.dev
- **Account:** wearepartnerha@gmail.com (free plan, DO with SQLite namespace)
- Verified: `node test/cf_smoke_test.js https://safeblog-be.wearepartnerha.workers.dev`
  → **18/18 passed on production**
- Secrets set: `MONGODB_URI`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`
- Optional: set `PUBLIC_BLOG_URL` to your canonical public domain so shared
  profile links (`/u/<username>`) always use it. If unset, links automatically
  use the host that served the request.
- FCM uses the built-in service account in `services/firebase-account.js`
  (no secret needed unless rotating)
- The APK now points at the Workers URL (`api_config.dart` updated)

## Multi-Cloudflare Account Deployment (Load Sharing + Failover)

The mobile app includes a client-side load balancer (`mobile/lib/services/backend_pool.dart`)
that distributes requests round-robin across multiple Cloudflare Worker deployments and
automatically fails over (with cooldown) if any account hits rate/quota limits (`429`, `503`,
timeouts, or network errors).

To deploy to additional Cloudflare accounts:
1. Log in to the target Cloudflare account: `npx wrangler login`
2. Ensure `.env` has the **exact same** `MONGODB_URI`, `JWT_SECRET`, and `GOOGLE_CLIENT_ID`
   (and optionally `BACKEND_NODES=https://worker1.workers.dev,https://worker2.workers.dev`).
3. Run `.\deploy-cf-secrets.ps1`
4. Add the new `https://safeblog-be.<subdomain>.workers.dev` URL to `ApiConfig.productionUrls`
   in `mobile/lib/config/api_config.dart` (or set `BACKEND_NODES` so existing APKs discover it
   automatically via `/api/chat/sync`).

## Cost / limits note

- Durable Objects are available on the free plan with limits; Workers **paid
  ($5/mo)** is recommended for comfortable SSE/DO usage. Free plan DO has
  daily request + duration limits that this app's polling cadence could hit.
- All traffic funnels through one DO instance (single region) — fine at this
  scale; it can be sharded per-chat later if ever needed.