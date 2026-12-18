/**
 * Cloudflare Worker entry point — thin router in front of the SafeBlog
 * Durable Object.
 *
 * The actual application (routes, controllers, SSE, MongoDB) lives in the
 * Durable Object (api/app-do.js) so that database connections can persist
 * across requests — plain Workers tear down I/O objects (sockets, monitors)
 * at the end of every request, which breaks connection pooling entirely.
 *
 * A single DO instance serves all traffic. For this app's scale (a stealth
 * chat between two phones) one instance is plenty and it behaves like a small
 * always-warm Node process.
 *
 * The instance NAME is the deployment lever: Cloudflare keeps an existing DO
 * instance pinned to the Worker version it was created with, so a plain
 * deploy never reaches it (that is why freshly added routes 404 in
 * production while every older route keeps working). Bumping the name creates
 * a brand-new instance of the same class that runs the newest code — no
 * migration, no downtime, and the old instance (which holds no data) can be
 * deleted from the dashboard afterwards.
 */

import { SafeBlogDO } from './app-do.js';

// The DO class must be exported from the entry module.
export { SafeBlogDO };

// Bump this whenever a deploy adds/changes routes and the running DO is still
// on an older version (v2 = the /api/chat/gifs release, v3 = GIF pagination
// via the /api/chat/gifs?offset= cursor, v4 = 0ms in-DO SSE push + non-blocking FCM,
// v5 = /api/chat/sync delta endpoint + clientMessageId idempotency,
// v6 = encrypted PIN vault fields on User auth flows,
// v7 = real-time presence SSE + immediate offline endpoint,
// v8 = decoyToken on SECRET verifyPin/googleAuth + serverTime on /api/chat/poll,
// v9 = decoy blog comments, notifications, follow/unfollow, real search/sort
//      and timezone-correct Today/Calendar responses).
// v10 = real public profile share links (GET /u/:username) + request-derived
//       share URL instead of the hard-coded third-party domain.
// v11 = 10x faster messaging: cross-node SSE fan-out (POST
//       /api/internal/fanout-message), atomic chat metadata updateOne in
//       sendMessage, 300ms SSE db-sync poll + staggered secondary queries.
// v12 = profile status (text / photo / video / video link): /api/chat/status
//       routes + Status model.
// v13 = status photo cap aligned with the mobile 6 MB picker limit.
// v14 = status views: view count, viewers list, and reaction/comment context
//       attached to chat messages (StatusView / StatusInteraction models).
// v15 = 24-hour status expiry (expiresAt + TTL indexes).
// v16 = large-media GridFS storage: chat attachments and status photo/video are
//       offloaded to MongoDB GridFS + served via signed GET /api/media/:id, so
//       the 16 MB per-document limit no longer caps uploads.
// v17 = followed-writer notifications: new_post Activity notifications + FCM
//       push when a writer you follow publishes a public story, plus
//       newest-first Explore feed ordering.
// v18 = fix followed-writer push taps: drop the legacy click_action so Android
//       uses the package launcher intent and actually opens the app.
// v19 = Thor Bot: per-account assistant user + pinned bot chat (services/
//       botService.js), bot settings API (/api/chat/bot), scheduled actions
//       (/api/chat/jobs) + the cron send engine (/api/jobs/run-due, driven by
//       the scheduled() handler below at every minute).
// v20 = AI (NVIDIA NIM) smart replies / summaries / translate / caption and
//       groups (public + invite-code private) with moderation.
// v21 = privacy features: ghost mode, device sessions + new-login alerts,
//       scheduled panic wipe on wrong PINs, and the self-destruct enforcer.
// v22 = enforced privacy for backed features: phone number / birthday / saved
//       music / gifts profile fields, message forwarding (forwardedMessages
//       audience), voice/video call signalling + history (calls audience,
//       CallLog model) and profile gifts (messaging audience).
// v23 = tappable profile connections: GET /api/blogs/profile/connections
//       returns a privacy-guarded Followers / Following list for a profile.
// v24 = fewer DB round trips on the chat hot paths: overlapped lookups in
//       getMessages / sendMessage and a cached Thor Bot ensure in the chat
//       list + delta sync.
// v25 = working voice/video calls: WebRTC signalling relay (CallSignal model,
//       POST /api/chat/calls/:id/signal, GET /calls/{ice,pending,signals}),
//       `call_signal` SSE events and incoming-call FCM pushes.
// v26 = fresh instance so the running DO picks up the TURN_* secrets (calls
//       need a TURN relay on mobile networks).
// v27 = finished calls are written into the chat as "call" messages
//       (missed / declined / answered + duration).
// v28 = the caller's own live stream also receives call-history entries.
// v29 = block/mute/notification rules, two-step password, PIN recovery and
//       account-settings routes (/api/auth/recover, /api/chat/two-step).
// v30 = Play Store compliance: in-app account deletion (DELETE /api/auth/account),
//       abuse reporting (POST /api/reports) and public legal pages
//       (/privacy, /account-deletion, /terms).
// v31 = fresh instance after a v30 deploy that started before those routes were
//       in the bundle (the pinned v30 instance kept serving the old Hono app).
// v32 = legal pages contact email updated to himanshuapps.dev@gmail.com.
// v33 = abuse hardening: global + per-route rate limits, per-route JSON body
//       caps, CORS origin allowlist, SSE auth via Authorization header only,
//       journal export (GET /api/blogs/export) and the PIN vault key chain
//       (CONSOLE_PIN_KEY with JWT_SECRET fallback during rotation).
const DO_INSTANCE_NAME = 'safeblog-app-v33';

export default {
  async fetch(request, env) {
    const id = env.SAFEBLOG.idFromName(DO_INSTANCE_NAME);
    const stub = env.SAFEBLOG.get(id);
    return stub.fetch(request);
  },

  // Cloudflare Cron Trigger (see [triggers] in wrangler.toml, every minute).
  // Forwarded to the DO's normal /api/jobs/run-due route with the shared cron
  // secret, so the send engine runs with the same warm mongoose connection the
  // rest of the app uses.
  async scheduled(event, env, ctx) {
    const secret =
      env.CRON_SECRET || env.FANOUT_SECRET || env.JWT_SECRET || '';
    const id = env.SAFEBLOG.idFromName(DO_INSTANCE_NAME);
    const stub = env.SAFEBLOG.get(id);
    const url = `https://safeblog.internal/api/jobs/run-due?secret=${encodeURIComponent(
      secret
    )}`;
    ctx.waitUntil(
      stub
        .fetch(url, { method: 'POST' })
        .then((res) => {
          if (!res.ok) {
            console.error('[cron] run-due responded', res.status);
          }
        })
        .catch((err) => console.error('[cron] run-due failed:', err.message))
    );
  },
};