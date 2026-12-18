const express = require('express');
const cors = require('cors');
require('dotenv').config();

const connectToDatabase = require('../config/db');
const authRoutes = require('../routes/authRoutes');
const blogRoutes = require('../routes/blogRoutes');
const blogController = require('../controllers/blogController');
const chatRoutes = require('../routes/chatRoutes');
const reportRoutes = require('../routes/reportRoutes');
const mediaController = require('../controllers/mediaController');
const jobController = require('../controllers/jobController');
const sseService = require('../services/sseService');
const legalPages = require('../services/legalPages');
const { expressCorsOrigin } = require('../config/cors');
const { rateLimitMiddleware } = require('../middleware/rateLimit');
const {
  LARGE_BODY_LIMIT_BYTES,
  resolveBodyLimit,
} = require('../middleware/bodyLimit');

const app = express();

// Global Middleware
app.use(
  cors({
    origin: expressCorsOrigin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Cache-Control', 'X-Requested-With'],
  })
);

// Per-IP rate limiting (in-memory, see middleware/rateLimit.js). Mounted
// before body parsing so abusive requests are rejected cheaply.
app.use(rateLimitMiddleware);

// Body limits are per-route: most endpoints cap at 1 MB, and only the routes
// that accept base64 media attachments (offloaded to GridFS — see
// services/mediaService.js) get the large 100 MB cap, which matches the
// Cloudflare Workers request limit. (Vercel serverless itself caps request
// bodies at 4.5 MB, so the Cloudflare deployment is the one that can accept
// large files.)
const jsonDefault = express.json({ limit: '1mb' });
const jsonLarge = express.json({ limit: '100mb' });
const urlencodedDefault = express.urlencoded({ extended: true, limit: '1mb' });
const urlencodedLarge = express.urlencoded({ extended: true, limit: '100mb' });
app.use((req, res, next) => {
  const limit = resolveBodyLimit(req.method, req.path);
  const jsonParser = limit >= LARGE_BODY_LIMIT_BYTES ? jsonLarge : jsonDefault;
  const urlencodedParser =
    limit >= LARGE_BODY_LIMIT_BYTES ? urlencodedLarge : urlencodedDefault;
  jsonParser(req, res, (err) => {
    if (err) return next(err);
    urlencodedParser(req, res, next);
  });
});

// Middleware to ensure DB connection before handling requests
app.use(async (req, res, next) => {
  try {
    if (process.env.MONGODB_URI) {
      await connectToDatabase();
    }
  } catch (err) {
    console.error('[SafeBlog DB Middleware] Connection error:', err.message);
  }
  next();
});

// Root / Info Route
app.get('/', (req, res) => {
  res.status(200).json({
    name: 'Safe Blog API',
    status: 'online',
    version: '2.0.0',
    description: 'Dual-PIN journaling & private chat backend',
    timestamp: new Date().toISOString(),
  });
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  const isDbConnected = Boolean(global.mongoose && global.mongoose.conn);
  res.status(200).json({
    status: 'healthy',
    databaseConnected: isDbConnected,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// Public legal pages (required for Google Play listing: privacy policy URL,
// account deletion URL and terms of use). Hosted here so no extra site is needed.
const sendLegalPage = (builder) => (req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.status(200).type('html').send(builder());
};
app.get(['/privacy', '/privacy-policy'], sendLegalPage(legalPages.privacyPolicyHtml));
app.get(['/account-deletion', '/delete-account'], sendLegalPage(legalPages.accountDeletionHtml));
app.get('/terms', sendLegalPage(legalPages.termsHtml));

// Direct alias for backward-compatible Phase 1 daily prompt
app.get('/api/blogs/prompts/today', blogController.getLegacyTodayPrompt);

// Latest published Safe Blog mobile build. The app's Help → "Check for
// Updates" compares `latestVersion` against the installed build.
const { appVersion } = require('../services/appVersion');
app.get('/api/app/version', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.status(200).json({
    ...appVersion(),
    timestamp: new Date().toISOString(),
  });
});

// Public shareable profile page (used by the profile tab share link)
app.get('/u/:username', async (req, res) => {
  try {
    const baseUrl = blogController.resolvePublicBaseUrl(req);
    const page = await blogController.buildPublicProfilePage(
      req.params.username,
      baseUrl
    );
    res.status(page.status).type('html').send(page.html);
  } catch (error) {
    console.error('[PublicProfilePage] Error:', error);
    res
      .status(500)
      .type('html')
      .send('<h1>Something went wrong</h1><p>Please try again.</p>');
  }
});

// Modular Routes
app.use('/api/auth', authRoutes);
app.use('/api/blogs', blogRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/reports', reportRoutes);

// GridFS media bytes. Access is granted by a signed token in the `t` query
// parameter (see services/mediaService.js) rather than the Authorization
// header, so the app's Image.network / plain GET calls can load it.
app.get('/api/media/:id', mediaController.serveMedia);

// Cron: deliver due scheduled actions (Thor Bot). Cloudflare Cron Triggers or
// Vercel Cron hit this with the shared secret; it can also be called manually
// for testing. Protected by CRON_SECRET (falling back to FANOUT/JWT secret).
const handleRunDue = (req, res) => {
  const expected =
    process.env.CRON_SECRET ||
    process.env.FANOUT_SECRET ||
    process.env.JWT_SECRET ||
    '';
  const authHeader = req.get('authorization') || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const provided = req.get('x-cron-secret') || bearer || req.query.secret || '';
  if (!expected || provided !== expected) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return jobController.runDue(req, res);
};
app.get('/api/jobs/run-due', handleRunDue);
app.post('/api/jobs/run-due', handleRunDue);

// Internal: cross-node SSE fan-out (called by another backend node right
// after it persisted a message, so this node's local SSE clients receive it
// in 0ms instead of waiting for the DB poll). No user JWT — a shared secret
// (FANOUT_SECRET, falling back to JWT_SECRET, identical on every node) is
// required instead. See services/fanoutService.js.
app.post('/api/internal/fanout-message', express.json({ limit: '1mb' }), (req, res) => {
  const expected = process.env.FANOUT_SECRET || process.env.JWT_SECRET || '';
  const provided = req.get('x-fanout-secret') || '';
  if (!expected || provided !== expected) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const { message, participantIds } = req.body || {};
  if (!message || !message._id || !Array.isArray(participantIds) || participantIds.length === 0) {
    return res.status(400).json({ error: 'Invalid payload' });
  }

  sseService.broadcastNewMessage(message, participantIds);
  res.status(200).json({ success: true });
});

// 404 Handler
app.use((req, res) => {
  // `req.path` (not originalUrl): query strings can carry sensitive values
  // and echoing them back puts them in proxy/response logs.
  res.status(404).json({ error: 'Endpoint not found', path: req.path });
});

// Global Error Handler
app.use((err, req, res, next) => {
  if (
    err &&
    (err.type === 'entity.too.large' ||
      err.status === 413 ||
      err.statusCode === 413)
  ) {
    return res.status(413).json({
      error: 'Request body too large',
      code: 'PAYLOAD_TOO_LARGE',
    });
  }
  if (
    err &&
    (err.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError &&
        (err.status === 400 || err.statusCode === 400)))
  ) {
    return res.status(400).json({
      error: 'Invalid JSON body',
      code: 'INVALID_JSON',
    });
  }
  console.error('[SafeBlog Server Error]', err.stack);
  res.status(500).json({ error: 'Internal Server Error', message: err.message });
});

// Listen locally if executed directly (Not in Vercel Serverless environment)
if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[SafeBlog] Server running on http://localhost:${PORT}`);
    console.log(`[SafeBlog] SSE Stream ready at http://localhost:${PORT}/api/chat/stream`);
  });
}

// Export for Vercel serverless deployment
module.exports = app;
