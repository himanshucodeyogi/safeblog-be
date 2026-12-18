const jwt = require('jsonwebtoken');

const DEV_FALLBACK_SECRET = 'safeblog_super_secret_jwt_key_development_only';

/**
 * True when the code is running somewhere real (not a local dev shell).
 * Used to fail closed instead of silently falling back to a secret that is
 * published in this repository.
 */
function isDeployedRuntime() {
  // Cloudflare Workers: nodejs_compat exposes a `navigator` whose user agent
  // identifies the runtime, so a Worker deploy is detected even when NODE_ENV
  // was never set.
  try {
    if (
      typeof navigator !== 'undefined' &&
      /Cloudflare-Workers/i.test(String(navigator.userAgent || ''))
    ) {
      return true;
    }
  } catch (_) {}
  return (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL === '1' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.CF_PAGES === '1'
  );
}

/**
 * Signing secret for every token in the app.
 *
 * The old `|| 'safeblog_..._development_only'` fallback meant that a deploy
 * with a missing JWT_SECRET accepted tokens signed with a public constant —
 * anyone could mint `{ mode: 'SECRET' }` and read every chat. In a deployed
 * runtime we now refuse to start instead.
 */
function resolveJwtSecret() {
  const fromEnv = (process.env.JWT_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  if (isDeployedRuntime()) {
    throw new Error(
      '[auth] JWT_SECRET is not set. Refusing to start in a deployed runtime.'
    );
  }
  console.warn(
    '[auth] JWT_SECRET is not set — using the insecure development fallback. ' +
      'Set JWT_SECRET before deploying.'
  );
  return DEV_FALLBACK_SECRET;
}

const JWT_SECRET = resolveJwtSecret();

/**
 * Verifies JWT token from the Authorization: Bearer header.
 *
 * Query-string tokens (?token=) are deliberately NOT accepted: URLs end up in
 * proxy logs, browser history and crash reports, which would leak the session
 * JWT. SSE clients must send the header (the mobile app already does).
 */
function authenticateToken(req, res, next) {
  let token = null;

  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({
      error: 'Authentication required',
      code: 'AUTH_TOKEN_MISSING',
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded; // { userId, mode: 'DECOY' | 'SECRET', email, username }
    next();
  } catch (err) {
    return res.status(401).json({
      error: 'Invalid or expired authentication token',
      code: 'AUTH_TOKEN_INVALID',
    });
  }
}

/**
 * Gatekeeper Mode Enforcement:
 * Ensures the token was generated via the correct PIN:
 * - 'DECOY' mode for Journal / Blog routes
 * - 'SECRET' mode for Private Chat routes (Strict Data Isolation)
 */
function requireMode(expectedMode) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (req.user.mode !== expectedMode) {
      return res.status(403).json({
        error: `Access Denied: Requires ${expectedMode} interface mode.`,
        code: 'INTERFACE_MODE_MISMATCH',
        currentMode: req.user.mode,
        requiredMode: expectedMode,
      });
    }

    next();
  };
}

/**
 * Optional authentication middleware for public endpoints
 */
function optionalAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      req.user = decoded;
    } catch (err) {
      // Ignore token errors for optional auth
    }
  }
  next();
}

/**
 * Helper to generate scoped JWT tokens
 */
function generateToken(payload, expiresIn = '30d') {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

module.exports = {
  authenticateToken,
  requireMode,
  optionalAuth,
  generateToken,
  JWT_SECRET,
};
