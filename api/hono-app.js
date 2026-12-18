/**
 * Cloudflare Workers routing layer (Hono).
 *
 * This is a 1:1 mirror of the Express route files (routes/*.js) — same paths,
 * same middleware, same registration order — so behaviour is identical to the
 * Vercel deployment. Controllers/middleware are the ORIGINAL ones; the
 * req/res adaptation lives in ./express-compat.js.
 *
 * The Express app (api/index.js + routes/) stays untouched and keeps working
 * on Vercel until the cutover is complete.
 */

const { Hono } = require('hono');
const { cors } = require('hono/cors');
const { handler, middleware } = require('./express-compat');

const authController = require('../controllers/authController');
const blogController = require('../controllers/blogController');
const chatController = require('../controllers/chatController');
const statusController = require('../controllers/statusController');
const mediaController = require('../controllers/mediaController');
const botController = require('../controllers/botController');
const jobController = require('../controllers/jobController');
const templateController = require('../controllers/templateController');
const autoReplyController = require('../controllers/autoReplyController');
const broadcastController = require('../controllers/broadcastController');
const groupController = require('../controllers/groupController');
const aiController = require('../controllers/aiController');
const privacyController = require('../controllers/privacyController');
const reportController = require('../controllers/reportController');
const sseService = require('../services/sseService');
const legalPages = require('../services/legalPages');
const { appVersion } = require('../services/appVersion');
const {
  authenticateToken,
  optionalAuth,
  requireMode,
} = require('../middleware/auth');
const { honoCorsOrigin } = require('../config/cors');
const { evaluateRateLimit } = require('../middleware/rateLimit');
const { INTERNAL_BODY_LIMIT_BYTES } = require('../middleware/bodyLimit');

const app = new Hono();

// Same CORS policy as the Express cors() config in api/index.js
app.use(
  '*',
  cors({
    origin: honoCorsOrigin,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'Cache-Control',
      'X-Requested-With',
    ],
  })
);

// Per-IP rate limiting (middleware/rateLimit.js), mounted before any route or
// body parsing so abusive requests are rejected cheaply.
app.use('*', async (c, next) => {
  const result = evaluateRateLimit({
    method: c.req.method,
    path: c.req.path,
    headers: c.req.raw.headers,
  });
  if (result.limited) {
    return c.json(
      {
        error: result.rule.message,
        code: 'RATE_LIMITED',
        retryAfterSeconds: result.retryAfterSeconds,
      },
      429,
      { 'Retry-After': String(result.retryAfterSeconds) }
    );
  }
  await next();
});

// ---------------------------------------------------------------- root info
app.get('/', (c) =>
  c.json({
    name: 'Safe Blog API',
    status: 'online',
    version: '2.0.0',
    description: 'Dual-PIN journaling & private chat backend',
    timestamp: new Date().toISOString(),
  })
);

app.get('/api/health', async (c) => {
  let databaseConnected = false;
  try {
    await require('../config/db')();
    databaseConnected = Boolean(global.mongoose && global.mongoose.conn);
  } catch (_) {}
  return c.json({
    status: 'healthy',
    databaseConnected,
    timestamp: new Date().toISOString(),
  });
});

// Public legal pages (Google Play privacy policy / account deletion / terms)
const sendLegalPage = (builder) => (c) =>
  c.body(builder(), 200, {
    'Content-Type': 'text/html; charset=UTF-8',
    'Cache-Control': 'public, max-age=3600',
  });
app.get('/privacy', sendLegalPage(legalPages.privacyPolicyHtml));
app.get('/privacy-policy', sendLegalPage(legalPages.privacyPolicyHtml));
app.get('/account-deletion', sendLegalPage(legalPages.accountDeletionHtml));
app.get('/delete-account', sendLegalPage(legalPages.accountDeletionHtml));
app.get('/terms', sendLegalPage(legalPages.termsHtml));

// Direct alias for backward-compatible Phase 1 daily prompt
app.get('/api/blogs/prompts/today', handler(blogController.getLegacyTodayPrompt));

// Latest published Safe Blog mobile build (Help → "Check for Updates").
app.get('/api/app/version', (c) =>
  c.json({ ...appVersion(), timestamp: new Date().toISOString() })
);

// Public shareable profile page (used by the profile tab share link)
app.get('/u/:username', async (c) => {
  try {
    const page = await blogController.buildPublicProfilePage(
      c.req.param('username'),
      new URL(c.req.url).origin
    );
    return c.body(page.html, page.status, {
      'Content-Type': 'text/html; charset=UTF-8',
    });
  } catch (error) {
    console.error('[PublicProfilePage] Error:', error);
    return c.html(
      '<h1>Something went wrong</h1><p>Please try again.</p>',
      500
    );
  }
});

// --------------------------------------------------- media (GridFS bytes)
// Public-but-signed: access is granted by the HMAC token in the `t` query
// parameter (see services/mediaService.js), not the Authorization header, so
// Image.network / plain GET calls from the app can render the file.
app.get('/api/media/:id', handler(mediaController.serveMedia));

// Cron: deliver due scheduled actions (Thor Bot). Cloudflare Cron Triggers hit
// this through api/worker.js's scheduled() handler; Vercel Cron hits it
// directly with `Authorization: Bearer $CRON_SECRET` when CRON_SECRET is set.
// A manual call can pass `x-cron-secret` or `?secret=` instead.
const runDueHandler = handler(jobController.runDue);
const runDueEndpoint = async (c) => {
  const expected =
    process.env.CRON_SECRET ||
    process.env.FANOUT_SECRET ||
    process.env.JWT_SECRET ||
    '';
  const authHeader = c.req.header('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const provided =
    c.req.header('x-cron-secret') || bearer || c.req.query('secret') || '';
  if (!expected || provided !== expected) {
    return c.json({ error: 'Forbidden' }, 403);
  }
  return runDueHandler(c);
};
app.get('/api/jobs/run-due', runDueEndpoint);
app.post('/api/jobs/run-due', runDueEndpoint);

// --------------------------------------------------- internal: SSE fan-out
// Called by ANOTHER backend node right after it persisted a message, so this
// node's local SSE clients get the message in 0ms instead of waiting for the
// 300ms DB poll. Not user-facing: no JWT, a shared secret (FANOUT_SECRET,
// falling back to JWT_SECRET which is identical on every node) is required
// instead. See services/fanoutService.js.
app.post('/api/internal/fanout-message', async (c) => {
  const expected = process.env.FANOUT_SECRET || process.env.JWT_SECRET || '';
  const provided = c.req.header('x-fanout-secret') || '';
  if (!expected || provided !== expected) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const declared = Number(c.req.header('content-length'));
  if (Number.isFinite(declared) && declared > INTERNAL_BODY_LIMIT_BYTES) {
    return c.json(
      { error: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' },
      413
    );
  }
  let rawBody = '';
  try {
    rawBody = await c.req.text();
  } catch (_) {
    rawBody = '';
  }
  if (new TextEncoder().encode(rawBody).length > INTERNAL_BODY_LIMIT_BYTES) {
    return c.json(
      { error: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' },
      413
    );
  }
  let body = null;
  try {
    body = rawBody ? JSON.parse(rawBody) : null;
  } catch (_) {
    body = null;
  }
  const message = body?.message;
  const participantIds = Array.isArray(body?.participantIds)
    ? body.participantIds
    : null;
  if (!message || !message._id || !participantIds || participantIds.length === 0) {
    return c.json({ error: 'Invalid payload' }, 400);
  }

  // The stream handlers registered in api/sse-handler.js deliver this to the
  // recipient's open connection(s) on THIS node and dedupe by message id.
  sseService.broadcastNewMessage(message, participantIds);
  return c.json({ success: true }, 200);
});

// ---------------------------------------------------------------- auth
const auth = new Hono();

auth.post('/register', handler(authController.register));
auth.post('/verify-pin', handler(authController.verifyPin));
auth.post('/google', handler(authController.googleAuth));
auth.post('/recover', handler(authController.requestPinReset));
auth.get('/google-debug', handler(authController.googleDebug));

auth.get('/me', middleware(authenticateToken), handler(authController.getMe));
auth.post('/fcm-token', middleware(authenticateToken), handler(authController.updateFcmToken));
auth.delete('/fcm-token', middleware(authenticateToken), handler(authController.clearFcmToken));
auth.put(
  '/pins',
  middleware(authenticateToken),
  middleware(requireMode('SECRET')),
  handler(authController.updatePins)
);
auth.delete(
  '/account',
  middleware(authenticateToken),
  middleware(requireMode('SECRET')),
  handler(authController.deleteAccount)
);

// Telegram-style profile customization (own profile)
auth.put(
  '/profile',
  middleware(authenticateToken),
  handler(authController.updateProfile)
);

app.route('/api/auth', auth);

// ---------------------------------------------------------------- blogs
const blogs = new Hono();

blogs.get('/today', middleware(optionalAuth), handler(blogController.getTodayData));
blogs.get('/explore', middleware(optionalAuth), handler(blogController.getExploreFeed));
blogs.get('/profile', middleware(optionalAuth), handler(blogController.getUserProfile));
blogs.get('/profile/connections', middleware(optionalAuth), handler(blogController.getConnections));
blogs.get('/calendar/review', middleware(authenticateToken), handler(blogController.getCalendarData));
// Notifications must come before /:id so "notifications" is not treated as an id.
blogs.get('/notifications', middleware(authenticateToken), handler(blogController.getNotifications));
blogs.patch(
  '/notifications/read',
  middleware(authenticateToken),
  handler(blogController.markNotificationsRead)
);
// Journal export (must come before /:id so "export" is not treated as an id).
blogs.get('/export', middleware(authenticateToken), handler(blogController.exportBlogs));
blogs.get('/:id/comments', middleware(optionalAuth), handler(blogController.getComments));
// Specific ID route must come after the specific path routes (Express order)
blogs.get('/:id', middleware(optionalAuth), handler(blogController.getEntryById));

blogs.use('*', middleware(authenticateToken));

blogs.post('/', handler(blogController.createEntry));
blogs.put('/:id', handler(blogController.updateEntry));
blogs.delete('/:id', handler(blogController.deleteEntry));
blogs.post('/:id/like', handler(blogController.toggleLike));
blogs.post('/:id/bookmark', handler(blogController.toggleBookmark));
blogs.post('/:id/comments', handler(blogController.addComment));
blogs.delete('/:id/comments/:commentId', handler(blogController.deleteComment));
blogs.post('/authors/:id/follow', handler(blogController.toggleFollow));

app.route('/api/blogs', blogs);

// ---------------------------------------------------------------- chat
const chat = new Hono();

// All chat routes require authentication
chat.use('*', middleware(authenticateToken));

// Before the SECRET-mode wall: decoy-mode allowed endpoints
chat.get('/poll', handler(chatController.pollGhostNotifications));
chat.patch('/presence/heartbeat', handler(chatController.heartbeatPresence));
chat.post('/presence/offline', handler(chatController.offlinePresence));
chat.patch('/presence/offline', handler(chatController.offlinePresence));

chat.use('*', middleware(requireMode('SECRET')));

chat.get('/users/search', handler(chatController.searchUsers));

// Profile status (text / photo / video / video link)
chat.get('/status/me', handler(statusController.getMyStatus));
chat.put('/status/me', handler(statusController.upsertMyStatus));
chat.delete('/status/me', handler(statusController.deleteMyStatus));
chat.get('/status/feed', handler(statusController.getStatusFeed));
chat.get('/status/user/:userId', handler(statusController.getUserStatus));
chat.get('/status/id/:statusId', handler(statusController.getStatusById));
chat.post('/status/:statusId/view', handler(statusController.recordStatusView));
chat.get('/status/:statusId/viewers', handler(statusController.getStatusViewers));

  // Real GIF search (Giphy/Tenor proxy; see services/gifService.js)
  chat.get('/gifs', handler(chatController.getGifs));
chat.get('/sync', handler(chatController.syncDelta));
chat.get('/conversations', handler(chatController.getConversations));
chat.post('/conversations', handler(chatController.getOrCreateConversation));
chat.post('/conversations/:chatId/typing', handler(chatController.signalTyping));
chat.delete('/conversations/:chatId', handler(chatController.deleteConversation));
chat.delete('/conversations/:chatId/messages', handler(chatController.clearChatHistory));
chat.patch('/conversations/:chatId/mute', handler(chatController.toggleMute));
chat.patch('/conversations/:chatId/archive', handler(chatController.toggleArchive));
chat.patch('/conversations/:chatId/pin', handler(chatController.togglePinChat));
chat.patch('/conversations/:chatId/pin-message', handler(chatController.togglePinMessage));
chat.patch('/conversations/:chatId/timer', handler(chatController.setSelfDestructTimer));
// Telegram-style LOCAL contact customization (custom name / emoji / color per chat)
chat.put(
  '/conversations/:chatId/contact-profile',
  handler(chatController.updateContactProfile)
);
chat.get('/conversations/:chatId/messages', handler(chatController.getMessages));

chat.post('/messages', handler(chatController.sendMessage));
chat.delete('/messages/:messageId', handler(chatController.deleteMessage));
  chat.put('/messages/:messageId', handler(chatController.editMessage));
chat.patch('/messages/read', handler(chatController.markAsRead));
chat.post('/messages/:messageId/react', handler(chatController.addReaction));
chat.post('/messages/:messageId/forward', handler(chatController.forwardMessage));

// Voice / video calls (signalling + history; honours the "Calls" audience)
chat.get('/calls', handler(chatController.listCalls));
chat.post('/calls', handler(chatController.createCall));
// NOTE: the fixed GET paths below must stay above anything with /:callId.
chat.get('/calls/ice', handler(chatController.getCallIceServers));
chat.get('/calls/pending', handler(chatController.getPendingCalls));
chat.get('/calls/signals', handler(chatController.getCallSignals));
chat.post('/calls/:callId/signal', handler(chatController.postCallSignal));
chat.patch('/calls/:callId', handler(chatController.updateCallStatus));

// Profile gifts (honour the recipient's messaging audience)
chat.post('/gifts', handler(chatController.sendGift));

// Thor Bot — per-account assistant profile & settings
chat.get('/bot', handler(botController.getBot));
chat.patch('/bot', handler(botController.updateBot));

// Scheduled actions (messages / reminders)
chat.post('/jobs', handler(jobController.createJob));
chat.get('/jobs', handler(jobController.listJobs));
chat.get('/jobs/:id', handler(jobController.getJob));
chat.patch('/jobs/:id', handler(jobController.updateJob));
chat.delete('/jobs/:id', handler(jobController.cancelJob));
chat.post('/jobs/:id/run-now', handler(jobController.runJobNow));

// Quick-reply templates
chat.get('/templates', handler(templateController.listTemplates));
chat.post('/templates', handler(templateController.createTemplate));
chat.patch('/templates/:id', handler(templateController.updateTemplate));
chat.delete('/templates/:id', handler(templateController.deleteTemplate));

// Away auto-reply settings
chat.get('/autoreply', handler(autoReplyController.getAutoReply));
chat.patch('/autoreply', handler(autoReplyController.updateAutoReply));

// Broadcast one message to many contacts
chat.post('/broadcast', handler(broadcastController.broadcast));

// Thor Bot AI features (NVIDIA NIM).
chat.get('/ai/status', handler(aiController.getStatus));
chat.post('/ai/smart-replies', handler(aiController.smartReplies));
chat.post('/ai/summarize', handler(aiController.summarize));
chat.post('/ai/translate', handler(aiController.translate));
chat.post('/ai/caption', handler(aiController.caption));
chat.post('/ai/command', handler(aiController.command));

// Privacy & security: ghost mode, device sessions, panic wipe.
chat.get('/privacy', handler(privacyController.getPrivacy));
chat.patch('/privacy', handler(privacyController.updatePrivacy));
chat.put('/two-step', handler(privacyController.setTwoStep));
chat.get('/devices', handler(privacyController.listDevices));
chat.delete('/devices/:id', handler(privacyController.revokeDevice));
chat.post('/devices/revoke-others', handler(privacyController.revokeOthers));
chat.post('/panic-wipe', handler(privacyController.panicWipe));

// Group chats (public + private). Join is invite-code only — no discovery.
chat.post('/groups', handler(groupController.createGroup));
chat.get('/groups', handler(groupController.listGroups));
chat.post('/groups/join', handler(groupController.joinGroup));
chat.get('/groups/:groupId', handler(groupController.getGroup));
chat.patch('/groups/:groupId', handler(groupController.updateGroup));
chat.delete('/groups/:groupId', handler(groupController.deleteGroup));
chat.post('/groups/:groupId/members', handler(groupController.addMembers));
chat.delete('/groups/:groupId/members/:memberId', handler(groupController.removeMember));
chat.post('/groups/:groupId/admins', handler(groupController.setAdmin));
chat.post('/groups/:groupId/invite/rotate', handler(groupController.rotateInvite));
chat.post('/groups/:groupId/leave', handler(groupController.leaveGroup));

// NOTE: GET /stream is handled natively in worker.js (long-lived SSE).
app.route('/api/chat', chat);

// ---------------------------------------------------------------- reports
// Abuse / objectionable content reports (Google Play UGC policy).
const reports = new Hono();
reports.post('/', middleware(authenticateToken), handler(reportController.createReport));
app.route('/api/reports', reports);

// ---------------------------------------------------------------- fallbacks
app.notFound((c) => c.json({ error: 'Endpoint not found', path: c.req.path }, 404));

app.onError((err, c) => {
  if (
    err &&
    (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413)
  ) {
    return c.json(
      { error: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' },
      413
    );
  }
  console.error('[SafeBlog Worker Error]', err);
  return c.json({ error: 'Internal Server Error', message: err.message }, 500);
});

module.exports = app;