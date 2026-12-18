/**
 * Express -> Hono compatibility shim.
 *
 * The Cloudflare Workers runtime cannot host Express's Node http server, but
 * every controller in this codebase speaks the small Express surface:
 *
 *   handler(req, res)  reading  req.user / req.params / req.query / req.body
 *                      writing   res.status(n).json(obj)
 *   middleware(req, res, next)  calling next() or res.status(n).json(obj)
 *
 * Routing (paths, params, ordering) is handled natively by Hono in
 * hono-app.js; this file only adapts the req/res objects so the existing
 * controllers and middleware run UNCHANGED on Workers.
 */

const { resolveBodyLimit } = require('../middleware/bodyLimit');

function buildReq(c) {
  const url = new URL(c.req.url);

  // Lower-cased headers, exactly like Node's req.headers
  const headers = {};
  c.req.raw.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  const forwardedFor = (headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip =
    headers['cf-connecting-ip'] ||
    forwardedFor ||
    headers['x-real-ip'] ||
    '';

  const req = {
    method: c.req.method,
    headers,
    ip,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    params: { ...c.req.param() },
    body: null,
    originalUrl: url.pathname + url.search,
    protocol: headers['x-forwarded-proto']?.split(',')[0]?.trim() || url.protocol.replace(':', ''),
    hostname: url.hostname,
    secure: url.protocol === 'https:',
    get(name) {
      return headers[String(name).toLowerCase()];
    },
    user: c.get('user') || null,
    waitUntil(promise) {
      const p = Promise.resolve(promise).catch((err) => {
        console.error('[waitUntil] background task error:', err?.message || err);
      });
      try {
        if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
          c.executionCtx.waitUntil(p);
        }
      } catch (_) {
        // No executionCtx (e.g. local unit tests) — promise still runs unawaited.
      }
    },
  };
  return req;
}

const bodyEncoder = new TextEncoder();

async function readJsonBody(c, req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
    req.body = {};
    return;
  }

  const limit = resolveBodyLimit(
    c.req.method,
    req.path || new URL(c.req.url).pathname
  );
  const declared = Number(c.req.header('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    req.bodyTooLarge = true;
    req.body = {};
    return;
  }

  let text = '';
  try {
    text = await c.req.text();
  } catch (_) {
    req.body = {};
    return;
  }

  if (bodyEncoder.encode(text).length > limit) {
    req.bodyTooLarge = true;
    req.body = {};
    return;
  }

  if (!text) {
    req.body = {};
    return;
  }
  try {
    req.body = JSON.parse(text);
  } catch (_) {
    req.body = {};
  }
}

function payloadTooLargeResponse(c) {
  return c.json(
    { error: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' },
    413
  );
}

function buildRes(c, state) {
  // Response headers set via res.set()/res.type() before send()/json().
  // Needed for binary responses (e.g. GET /api/media/:id).
  const headers = {};
  const res = {
    statusCode: 200,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(obj) {
      state.finished = true;
      state.response = c.json(obj, res.statusCode, headers);
      return res;
    },
    send(body) {
      state.finished = true;
      if (body === null || body === undefined) {
        state.response = c.body(null, res.statusCode, headers);
      } else if (typeof body === 'string') {
        state.response = c.body(body, res.statusCode, headers);
      } else if (body instanceof Uint8Array) {
        // Buffer is a Uint8Array subclass — binary passthrough.
        state.response = c.body(body, res.statusCode, headers);
      } else {
        state.response = c.json(body, res.statusCode, headers);
      }
      return res;
    },
    end() {
      state.finished = true;
      return res;
    },
    set(name, value) {
      if (typeof name === 'string' && value !== undefined) {
        headers[name] = value;
      }
      return res;
    },
    setHeader(name, value) {
      if (typeof name === 'string' && value !== undefined) {
        headers[name] = value;
      }
      return res;
    },
    header(name, value) {
      if (typeof name === 'string' && value !== undefined) {
        headers[name] = value;
      }
      return res;
    },
    type(value) {
      if (value) headers['Content-Type'] = value;
      return res;
    },
  };
  return res;
}

/**
 * Wrap an Express-style route handler `(req, res) => {}` as a Hono handler.
 */
function handler(expressHandler) {
  return async (c) => {
    const state = { response: null, finished: false };
    const req = buildReq(c);
    await readJsonBody(c, req);
    if (req.bodyTooLarge) return payloadTooLargeResponse(c);
    const res = buildRes(c, state);

    await expressHandler(req, res, () => {});

    if (state.response) return state.response;
    // Every controller in this app responds explicitly; a missing response
    // is a bug we surface instead of hanging the request.
    return c.json(
      { error: 'Handler produced no response', path: req.originalUrl },
      500
    );
  };
}

/**
 * Wrap an Express-style middleware `(req, res, next) => {}` as Hono
 * middleware. `req.user` set by auth middlewares propagates downstream.
 */
function middleware(expressMiddleware) {
  return async (c, next) => {
    const state = { response: null, finished: false };
    const req = buildReq(c);
    await readJsonBody(c, req);
    if (req.bodyTooLarge) return payloadTooLargeResponse(c);
    const res = buildRes(c, state);

    let nextCalled = false;
    await expressMiddleware(req, res, () => {
      nextCalled = true;
    });

    if (state.response) return state.response; // middleware rejected
    if (!nextCalled) return c.body(null, 204);

    if (req.user) c.set('user', req.user);
    await next();
  };
}

module.exports = { handler, middleware };