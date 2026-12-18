# Safe Blog

Safe Blog is a journaling app with a built-in private chat, backed by a Node.js / MongoDB API that runs on both Vercel (Express) and Cloudflare Workers (Hono inside a Durable Object).

The Flutter app opens with a 4-digit PIN pad and uses two different PINs to route to two separate spaces:

1. **Journal:** daily prompts, mood tracking, drafts, calendar, public stories, comments, follows and notifications.
2. **Private Chat:** real-time messaging (SSE), replies, reactions, read receipts, attachments, groups, calls, status updates and an optional assistant bot.

---

## Architecture & Tech Stack

### Mobile app (`mobile/`, Flutter)
- **Framework:** Flutter / Dart
- **State:** Riverpod
- **Storage:** `flutter_secure_storage` for session tokens, `shared_preferences` for theme settings
- **Real-time:** Server-Sent Events client over streaming HTTP (`Authorization: Bearer <jwt>` header, no query-string tokens)
- **Theming:** separate light/dark themes for the journal and the chat area

### Backend (Node.js)
- **Express entry point:** `api/index.js` (Vercel serverless function, `vercel.json` rewrites all paths to it)
- **Cloudflare Worker entry point:** `api/worker.js` → `SafeBlogDO` Durable Object (`api/app-do.js`) → Hono app (`api/hono-app.js`) with a small Express compatibility layer (`api/express-compat.js`) and native SSE handler (`api/sse-handler.js`)
- **Database:** MongoDB via Mongoose (cached connection pooling)
- **Auth:** JWT with Dual-PIN accounts, Google OAuth, PIN recovery and two-step protection
- **Media:** MongoDB GridFS, served through `GET /api/media/:id` (attachments up to 25 MB)
- **Push:** Firebase Cloud Messaging (data-only, neutral notification text)
- **Scheduler:** Cloudflare Cron Trigger / Vercel Cron → `POST /api/jobs/run-due`

Every middleware and route change must be made in both the Express app and the Hono app so the two deployments stay in parity.

### Console (`console/`, Astro)
- Web console for account/moderation support with an encrypted PIN vault (AES-256-GCM).
- Uses `CONSOLE_PIN_KEY`; falls back to `JWT_SECRET` with a startup warning, and decryption tries every configured key so keys can be rotated safely.

---

## Project Structure

```
blog app/
├── api/                      # Express app, Hono app, Workers/DO adapter, SSE handler
├── config/                   # DB connection, CORS allowlist, seed scripts
├── controllers/              # auth, blog (journal), chat and report handlers
├── middleware/               # JWT auth, rate limiting, body-size limits
├── models/                   # Mongoose schemas (User, DecoyBlog, PrivateChat, Message, Status, ...)
├── routes/                   # authRoutes, blogRoutes, chatRoutes, reportRoutes
├── services/                 # SSE hub, fan-out, FCM, media, calls, bot/AI, privacy, pin vault, ...
├── scripts/                  # syntax-check.js (lint), run-unit-tests.js
├── test/                     # Node test suites (unit + integration)
├── console/                  # Astro admin console (own package.json)
├── mobile/                   # Flutter app (git-ignored in this repo)
├── .github/workflows/ci.yml  # GitHub Actions CI (backend, mobile, console)
├── wrangler.toml             # Cloudflare Worker + Durable Object + cron config
├── vercel.json               # Vercel deployment config
└── .env.example              # Environment variable template
```

---

## Features

### Journal
- Today prompt, Explore feed with mood filters, editor with drafts, calendar and profile tabs
- Public stories with comments, follows and follow notifications
- Public share links at `/u/<username>` (set `PUBLIC_BLOG_URL` to force a canonical domain)
- Full journal export: `GET /api/blogs/export` (JSON download); the mobile app copies the same export to the clipboard from the profile tab

### Private Chat
- Conversations, groups, real-time SSE stream, replies, file/GIF messages, reactions, edit, delete/clear, forward, mute, archive, pin
- 24-hour status updates with viewers and reactions
- WebRTC voice/video calls with TURN relay support and call history in chat
- Scheduled messages and CRON delivery
- Thor Bot assistant chat plus AI smart replies, summaries, translate and caption (NVIDIA NIM)
- Privacy audiences (phone, birthday, music, gifts, calls, forwarded messages), ghost mode, device sessions with new-login alerts, panic wipe on wrong PINs, self-destruct timer
- Account deletion (`DELETE /api/auth/account`), abuse reports (`POST /api/reports`) and public legal pages (`/privacy`, `/terms`, `/account-deletion`)

---

## Security & Abuse Protections

- **Rate limits** (`middleware/rateLimit.js`): per-IP global limit (600 req/min) plus stricter rules for auth, PIN verification, recovery, search, AI, reports and SSE. Returns `429` with `Retry-After` and `code: "RATE_LIMITED"`.
- **Body-size caps** (`middleware/bodyLimit.js`): default JSON limit 1 MB; only specific routes (messages, status, profile, jobs, broadcast, groups) allow up to 100 MB. Oversized requests get `413` / `PAYLOAD_TOO_LARGE`.
- **CORS allowlist** (`config/cors.js`): set `CORS_ORIGINS` to a comma-separated list of allowed browser origins in production.
- **SSE auth:** the token is accepted only in the `Authorization: Bearer` header, never in the URL query string.
- **PIN vault:** dedicated `CONSOLE_PIN_KEY` recommended on every deploy; existing vault entries stay readable while rotating keys.
- **Transport & storage:** HTTPS only; messages are stored on the server so search, sync, moderation and multi-device delivery work across app installs.

---

## Environment Variables

Copy `.env.example` to `.env` and fill in values. Important keys:

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB connection string |
| `JWT_SECRET` | Long random JWT signing secret (required when deployed) |
| `GOOGLE_CLIENT_ID` | Optional Google Sign-In client ID |
| `PUBLIC_BLOG_URL` | Canonical public URL for profile share links |
| `CORS_ORIGINS` | Comma-separated browser origins allowed by CORS (empty = any) |
| `CONSOLE_PIN_KEY` | Dedicated key for the console PIN vault (recommended) |
| `CONSOLE_ADMIN_PASSWORD` | Console login passcode |
| `BACKEND_NODES` | Comma-separated list of all deployed worker URLs for cross-node fan-out |
| `FANOUT_SECRET` | Optional shared secret for `/api/internal/fanout-message` (defaults to `JWT_SECRET`) |
| `CRON_SECRET` | Shared secret for `/api/jobs/run-due` |
| `NVIDIA_API_KEY`, `NVIDIA_NIM_BASE_URL`, `NVIDIA_NIM_MODEL` | Thor Bot / AI features |
| `CF_TURN_KEY_ID`, `CF_TURN_API_TOKEN` or `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | TURN relay for calls |
| `APP_LATEST_VERSION`, `APP_DOWNLOAD_URL`, `APP_UPDATE_NOTES` | In-app update check |

Never commit `.env`, `.dev.vars`, `.env.local`, `vercel-env-*.txt`, or Firebase service-account files.

---

## Running Locally

```bash
npm install
cp .env.example .env        # then fill in MONGODB_URI and JWT_SECRET
npm run dev                 # Express API (default port 5000)
npm run cf:dev              # Cloudflare Worker via wrangler (uses .dev.vars)
```

Seed data:

```bash
npm run seed                # demo user
npm run seed:blogs          # 10 dummy public stories across all moods
```

Mobile app:

```bash
cd mobile
flutter pub get
flutter run
```

Astro console:

```bash
npm run console:dev         # npm --prefix console run dev
npm run console:build       # npm --prefix console run build
```

---

## Verification & CI

```bash
npm run lint                # node --check across backend JS files
npm run test:unit           # unit tests that mock Mongoose (no DB needed)
npm test                    # full backend integration suite (needs MongoDB)
```

Flutter checks (run in `mobile/`):

```bash
flutter analyze
flutter test
```

GitHub Actions workflow `.github/workflows/ci.yml` runs:
- **backend:** MongoDB service, `npm ci`, `npm run lint`, `npm run test:unit`, `npm test`
- **mobile:** `flutter analyze` and `flutter test` (only if `mobile/` is present in the checkout)
- **console:** `npm ci` and `npm run build` (only if `console/` is present)

---

## Deployment

### Express / Vercel
1. Set the environment variables in the Vercel project (`CORS_ORIGINS`, `CONSOLE_PIN_KEY`, etc.).
2. Deploy — `vercel.json` routes all requests to `api/index.js` and registers the `/api/jobs/run-due` cron.

### Cloudflare Worker
1. Set secrets with `npx wrangler secret put <NAME>` (see comments in `wrangler.toml`).
2. **Bump `DO_INSTANCE_NAME` in `api/worker.js`** whenever routes change so a fresh Durable Object instance runs the new code.
3. Run `npm run cf:deploy` for every backend node, then `npm run cf:tail` to verify.
