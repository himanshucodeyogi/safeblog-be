/**
 * SafeBlog Durable Object — the stateful "backend process".
 *
 * WHY a Durable Object?
 * Cloudflare Workers cannot reuse I/O objects (sockets, DB connections)
 * across requests — every request runs in its own I/O context, and anything
 * created there is torn down when the request ends. That makes a cached
 * mongoose connection impossible in a plain Worker (the driver's pooled
 * sockets + background monitors die with the first request, and every later
 * query hangs).
 *
 * A Durable Object is a long-lived, single-instance actor: its I/O context
 * survives between requests, so a MongoDB connection created inside it
 * persists (documented pattern: ~35 ms warm queries vs ~300 ms for
 * per-request connections, and no connection churn on Atlas).
 *
 * The DO runs the ENTIRE application — same Hono routes, same controllers,
 * same SSE stream. The Worker entry (api/worker.js) simply forwards every
 * request to the single "safeblog" DO instance.
 */

import { DurableObject } from 'cloudflare:workers';

import ensureDatabase from './db-global.js';
import honoApp from './hono-app.js';
import { handleChatStream } from './sse-handler.js';

export class SafeBlogDO extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);

    // Long-lived SSE stream (native Workers streaming + 1s DB poll).
    if (url.pathname === '/api/chat/stream') {
      return handleChatStream(request, this.ctx);
    }

    // Everything else: the Hono app (mounted routes from routes/*.js).
    try {
      await ensureDatabase();
    } catch (err) {
      console.error('[SafeBlogDO] DB connect failed:', err.message);
    }

    return honoApp.fetch(request, this.env, this.ctx);
  }
}