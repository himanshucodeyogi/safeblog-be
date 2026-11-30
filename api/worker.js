/**
 * Cloudflare Worker entry point — thin router in front of the SafeBlog
 * Durable Object.
 *
 * The actual application (routes, controllers, SSE, MongoDB) lives in the
 * Durable Object (api/app-do.js) so that database connections can persist
 * across requests — plain Workers tear down I/O objects (sockets, monitors)
 * at the end of every request, which breaks connection pooling entirely.
 *
 * A single DO instance named "safeblog" serves all traffic. For this app's
 * scale (a stealth chat between two phones) one instance is plenty, and it
 * behaves like a small always-warm Node process.
 */

import { SafeBlogDO } from './app-do.js';

// The DO class must be exported from the entry module.
export { SafeBlogDO };

export default {
  async fetch(request, env) {
    const id = env.SAFEBLOG.idFromName('safeblog');
    const stub = env.SAFEBLOG.get(id);
    return stub.fetch(request);
  },
};