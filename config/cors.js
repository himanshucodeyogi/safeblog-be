/**
 * CORS origin policy.
 *
 * By default (no CORS_ORIGINS configured) any origin is allowed, which keeps
 * the public backend usable from arbitrary web pages and the admin console.
 * Set CORS_ORIGINS to a comma-separated allowlist (e.g.
 * "https://console.example.com,https://example.com") to restrict browsers to
 * those origins. Mobile apps and server-to-server calls are unaffected —
 * CORS is a browser-only mechanism.
 */

function getAllowedOrigins() {
  return String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map((value) => value.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function normalizeOrigin(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\/+$/, '');
}

function isOriginAllowed(origin) {
  const allowed = getAllowedOrigins();
  if (allowed.length === 0) return true;
  if (!origin) return false;
  const normalized = normalizeOrigin(origin);
  return allowed.some(
    (entry) => entry === '*' || normalizeOrigin(entry) === normalized
  );
}

/**
 * Returns the Access-Control-Allow-Origin value for a request's Origin
 * header, or null when the origin is not allowed (no CORS header should be
 * sent).
 */
function resolveCorsOrigin(origin) {
  const allowed = getAllowedOrigins();
  if (allowed.length === 0) return '*';
  return origin && isOriginAllowed(origin) ? origin : null;
}

/**
 * Express `cors()` origin callback.
 */
function expressCorsOrigin(origin, callback) {
  const allowed = getAllowedOrigins();
  if (allowed.length === 0) return callback(null, true);
  if (!origin) return callback(null, true); // non-browser client
  return callback(null, isOriginAllowed(origin));
}

/**
 * Hono `cors()` origin callback.
 */
function honoCorsOrigin(origin) {
  return resolveCorsOrigin(origin) || '';
}

module.exports = {
  getAllowedOrigins,
  isOriginAllowed,
  resolveCorsOrigin,
  expressCorsOrigin,
  honoCorsOrigin,
};
