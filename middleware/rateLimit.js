/**
 * Lightweight in-memory fixed-window rate limiter.
 *
 * Shared by the Express app (api/index.js), the Cloudflare Workers Hono app
 * (api/hono-app.js) and the native SSE handler (api/sse-handler.js).
 *
 * Each isolate/process keeps its own counters. That is intentional: it needs
 * no external store, adds no latency, and still stops a single client from
 * hammering an endpoint (the per-account PIN lockout in authController is the
 * durable, cross-node protection for PIN guessing).
 */

const buckets = new Map();

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// Ordered from most specific to most general. `pattern` is matched against
// the request path (no query string).
const RULES = [
  {
    id: 'auth:register',
    method: 'POST',
    pattern: /^\/api\/auth\/register\/?$/,
    limit: 20,
    windowMs: HOUR,
    message: 'Too many sign-up attempts. Please try again later.',
  },
  {
    id: 'auth:verify-pin',
    method: 'POST',
    pattern: /^\/api\/auth\/verify-pin\/?$/,
    limit: 60,
    windowMs: 10 * MINUTE,
    message: 'Too many PIN attempts. Please wait a few minutes.',
  },
  {
    id: 'auth:google',
    method: 'POST',
    pattern: /^\/api\/auth\/google\/?$/,
    limit: 60,
    windowMs: 10 * MINUTE,
    message: 'Too many sign-in attempts. Please wait a few minutes.',
  },
  {
    id: 'auth:recover',
    method: 'POST',
    pattern: /^\/api\/auth\/recover\/?$/,
    limit: 30,
    windowMs: 10 * MINUTE,
    message: 'Too many recovery requests. Please wait a few minutes.',
  },
  {
    id: 'chat:search',
    method: 'GET',
    pattern: /^\/api\/chat\/users\/search\/?$/,
    limit: 120,
    windowMs: MINUTE,
    message: 'Too many searches. Please slow down.',
  },
  {
    id: 'chat:ai',
    method: null,
    pattern: /^\/api\/chat\/ai(\/.*)?$/,
    limit: 30,
    windowMs: MINUTE,
    message: 'Too many AI requests. Please wait a moment.',
  },
  {
    id: 'chat:stream',
    method: 'GET',
    pattern: /^\/api\/chat\/stream\/?$/,
    limit: 60,
    windowMs: 5 * MINUTE,
    message: 'Too many live connection attempts. Please wait a moment.',
  },
  {
    id: 'reports:create',
    method: 'POST',
    pattern: /^\/api\/reports\/?$/,
    limit: 30,
    windowMs: HOUR,
    message: 'Too many reports submitted. Please try again later.',
  },
];

const GLOBAL_RULE = {
  id: 'global',
  method: null,
  pattern: /^\/.*$/,
  limit: 600,
  windowMs: MINUTE,
  message: 'Too many requests. Please slow down.',
};

function normalizePath(value) {
  let path = String(value || '/');
  const queryIndex = path.indexOf('?');
  if (queryIndex !== -1) path = path.slice(0, queryIndex);
  const hashIndex = path.indexOf('#');
  if (hashIndex !== -1) path = path.slice(0, hashIndex);
  if (!path.startsWith('/')) path = '/' + path;
  return path;
}

function normalizeIp(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  // Express reports IPv4 clients on dual-stack sockets as ::ffff:1.2.3.4
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function readHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') {
    return headers.get(name) || '';
  }
  const lower = name.toLowerCase();
  if (headers[lower] !== undefined) return headers[lower];
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return '';
}

/**
 * Best-effort client IP. On Cloudflare `cf-connecting-ip` is set by the edge
 * and cannot be spoofed; behind Vercel/proxies the first X-Forwarded-For hop
 * is used.
 */
function getClientIp(reqOrHeaders) {
  const isReq = reqOrHeaders && typeof reqOrHeaders === 'object' && ('headers' in reqOrHeaders || 'socket' in reqOrHeaders || 'ip' in reqOrHeaders);
  const headers = isReq ? reqOrHeaders.headers : reqOrHeaders;
  const cf = readHeader(headers, 'cf-connecting-ip');
  const xff = readHeader(headers, 'x-forwarded-for');
  const real = readHeader(headers, 'x-real-ip');
  const forwarded = typeof xff === 'string' ? xff.split(',')[0] : '';
  const fallback = isReq
    ? reqOrHeaders.ip || reqOrHeaders.socket?.remoteAddress || ''
    : '';
  const ip = normalizeIp(cf || forwarded || real || fallback);
  return ip || 'unknown';
}

function isSkipPath(path) {
  return (
    path.startsWith('/api/internal/') ||
    path === '/api/jobs/run-due' ||
    path.startsWith('/api/jobs/run-due/')
  );
}

function pruneExpired(now) {
  if (buckets.size < 5000) return;
  for (const [key, entry] of buckets) {
    if (entry.resetAt <= now) buckets.delete(key);
  }
}

function consume(rule, ip, now) {
  const key = `${rule.id}:${ip}`;
  let entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + rule.windowMs };
    buckets.set(key, entry);
  }
  entry.count += 1;
  if (entry.count > rule.limit) {
    return {
      limited: true,
      rule,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { limited: false, rule };
}

/**
 * Evaluate a request against the rate-limit rules.
 *
 * @param {{ method?: string, path?: string, headers?: any, ip?: string }} input
 * @returns {{ limited: false } | { limited: true, rule: object, retryAfterSeconds: number }}
 */
function evaluateRateLimit({ method, path, headers, ip }) {
  const verb = String(method || 'GET').toUpperCase();
  if (verb === 'OPTIONS') return { limited: false };

  const normalizedPath = normalizePath(path);
  if (isSkipPath(normalizedPath)) return { limited: false };

  const clientIp = normalizeIp(ip) || getClientIp(headers);
  const now = Date.now();
  pruneExpired(now);

  let matched = null;
  for (const rule of RULES) {
    if (rule.method && rule.method !== verb) continue;
    if (!rule.pattern.test(normalizedPath)) continue;
    matched = rule;
    break;
  }

  if (matched) {
    const result = consume(matched, clientIp, now);
    if (result.limited) return result;
  }

  return consume(GLOBAL_RULE, clientIp, now);
}

const RATE_LIMIT_HEADERS = {
  'Content-Type': 'application/json',
};

/**
 * Express middleware. Sends 429 with Retry-After when the client is over its
 * budget.
 */
function rateLimitMiddleware(req, res, next) {
  const result = evaluateRateLimit({
    method: req.method,
    path: req.path || req.originalUrl || req.url,
    headers: req.headers,
    ip: req.ip,
  });
  if (!result.limited) return next();

  const payload = {
    error: result.rule.message,
    code: 'RATE_LIMITED',
    retryAfterSeconds: result.retryAfterSeconds,
  };
  if (typeof res.set === 'function') {
    res.set('Retry-After', String(result.retryAfterSeconds));
  } else if (typeof res.setHeader === 'function') {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
  }
  return res.status(429).json(payload);
}

/**
 * Reset all counters. Test helper only.
 */
function resetRateLimits() {
  buckets.clear();
}

module.exports = {
  rateLimitMiddleware,
  evaluateRateLimit,
  getClientIp,
  resetRateLimits,
  RULES,
  GLOBAL_RULE,
  RATE_LIMIT_HEADERS,
};
