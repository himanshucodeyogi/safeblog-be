/**
 * Request body size limits, shared by Express and the Workers compat shim.
 *
 * Most JSON endpoints never need more than a few kilobytes, so they get a
 * 1 MB cap. Only the handful of routes that accept base64 media attachments
 * (which are immediately offloaded to GridFS — see services/mediaService.js)
 * are allowed the large 100 MB cap (the Cloudflare Workers request limit).
 */

const KB = 1024;
const MB = 1024 * KB;

const DEFAULT_BODY_LIMIT_BYTES = 1 * MB;
const LARGE_BODY_LIMIT_BYTES = 100 * MB;
const INTERNAL_BODY_LIMIT_BYTES = 1 * MB;

const LARGE_BODY_ROUTES = [
  { method: 'POST', pattern: /^\/api\/chat\/messages\/?$/ },
  { method: 'PUT', pattern: /^\/api\/chat\/status\/me\/?$/ },
  { method: 'PUT', pattern: /^\/api\/auth\/profile\/?$/ },
  { method: 'POST', pattern: /^\/api\/chat\/jobs\/?$/ },
  { method: 'POST', pattern: /^\/api\/chat\/broadcast\/?$/ },
  { method: 'POST', pattern: /^\/api\/chat\/groups\/?$/ },
  { method: 'PATCH', pattern: /^\/api\/chat\/groups\/[^/]+\/?$/ },
];

function normalizePath(value) {
  let path = String(value || '/');
  const queryIndex = path.indexOf('?');
  if (queryIndex !== -1) path = path.slice(0, queryIndex);
  const hashIndex = path.indexOf('#');
  if (hashIndex !== -1) path = path.slice(0, hashIndex);
  if (!path.startsWith('/')) path = '/' + path;
  return path;
}

/**
 * Returns the maximum allowed request body size (in bytes) for a route.
 */
function resolveBodyLimit(method, path) {
  const verb = String(method || 'GET').toUpperCase();
  const normalizedPath = normalizePath(path);
  const large = LARGE_BODY_ROUTES.some(
    (rule) => rule.method === verb && rule.pattern.test(normalizedPath)
  );
  return large ? LARGE_BODY_LIMIT_BYTES : DEFAULT_BODY_LIMIT_BYTES;
}

module.exports = {
  DEFAULT_BODY_LIMIT_BYTES,
  LARGE_BODY_LIMIT_BYTES,
  INTERNAL_BODY_LIMIT_BYTES,
  LARGE_BODY_ROUTES,
  resolveBodyLimit,
  normalizePath,
};
