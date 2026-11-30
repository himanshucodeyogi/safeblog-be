/**
 * Shared lazy MongoDB connection (Workers-safe).
 *
 * IMPORTANT: this must be called from INSIDE a request handler, not at
 * module scope — workerd forbids async I/O (sockets, timers) during module
 * initialization ("Disallowed operation called within global scope").
 *
 * To keep the driver's background monitors from being torn down when the
 * first request finishes, the worker sets the
 * `no_handle_cross_request_promise_resolution` compatibility flag (see
 * wrangler.toml) — without it, monitor promises created in request scope get
 * canceled and every later query hangs.
 */
const connectToDatabase = require('../config/db.js');

let dbPromise = null;

function ensureDatabase() {
  if (!process.env.MONGODB_URI) return Promise.resolve();
  if (!dbPromise) {
    dbPromise = connectToDatabase().catch((err) => {
      // Allow a retry on the next request instead of caching the failure.
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

module.exports = ensureDatabase;