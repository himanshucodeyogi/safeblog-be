/**
 * Large media storage on MongoDB GridFS.
 *
 * WHY: chat attachments and profile-status media used to travel (and persist)
 * as base64 data URIs **inside the message / status document itself**. MongoDB
 * caps a single document at 16 MB, and base64 inflates raw bytes by ~33%, so
 * that design capped every file at roughly 11 MB.
 *
 * GridFS splits a file into small chunk documents in a separate collection, so
 * the 16 MB per-document limit no longer applies to the payload. This module is
 * the single entry point for:
 *
 *   - deciding whether a value is an inline base64 data URI
 *   - writing that payload into GridFS and returning a served media URL
 *   - reading a stored file back (for GET /api/media/:id)
 *   - deleting stored files when a message / status goes away
 *
 * The served URL carries an HMAC signature so an unguessable ObjectId is not
 * the only thing protecting the bytes.
 */

const mongoose = require('mongoose');
const crypto = require('crypto');

// Default GridFS bucket -> collections "media.files" and "media.chunks".
const BUCKET_NAME = 'media';

// Raw (pre-base64) hard cap for a single stored file. The mobile pickers stay
// below this (20 MB); this is the server-side safety net.
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

let _bucket = null;

function jwtSecret() {
  // No hard-coded fallback: a published constant would let anyone forge the
  // HMAC on /api/media/:id and fetch other people's attachments.
  let deployed = process.env.NODE_ENV === 'production' ||
    process.env.VERCEL === '1' ||
    process.env.CF_PAGES === '1';
  try {
    if (
      typeof navigator !== 'undefined' &&
      /Cloudflare-Workers/i.test(String(navigator.userAgent || ''))
    ) {
      deployed = true;
    }
  } catch (_) {}
  const secret =
    (process.env.JWT_SECRET || process.env.FANOUT_SECRET || '').trim() ||
    (deployed ? '' : 'safeblog-media-dev-only');
  if (!secret) {
    throw new Error(
      '[mediaService] JWT_SECRET (or FANOUT_SECRET) must be set to sign media URLs.'
    );
  }
  return secret;
}

/** Lazily create (and cache) the GridFS bucket on the live connection. */
function getBucket() {
  const conn = mongoose.connection;
  if (!conn || !conn.db) {
    throw new Error('Database connection is not ready for media storage');
  }
  if (!_bucket) {
    _bucket = new mongoose.mongo.GridFSBucket(conn.db, {
      bucketName: BUCKET_NAME,
    });
  }
  return _bucket;
}

/** True for `data:<mime>;base64,<payload>` strings. */
function isDataUri(value) {
  return typeof value === 'string' && /^data:[^;,]*;base64,/i.test(value);
}

/** Split a base64 data URI into { mime, buffer }. Returns null if malformed. */
function parseDataUri(dataUri) {
  if (!isDataUri(dataUri)) return null;
  const comma = dataUri.indexOf(',');
  if (comma < 0) return null;
  const header = dataUri.slice(0, comma);
  const payload = dataUri.slice(comma + 1);
  const mimeMatch = /^data:([^;,]+)/i.exec(header);
  const mime = (mimeMatch && mimeMatch[1]) || 'application/octet-stream';
  let buffer;
  try {
    buffer = Buffer.from(payload, 'base64');
  } catch (_) {
    return null;
  }
  if (!buffer || buffer.length === 0) return null;
  return { mime, buffer };
}

/** Persist a Buffer into GridFS; resolves to the new file ObjectId. */
async function saveBuffer(buffer, { filename, contentType } = {}) {
  const bucket = getBucket();
  const upload = bucket.openUploadStream(filename || 'file', {
    contentType: contentType || 'application/octet-stream',
  });
  await new Promise((resolve, reject) => {
    upload.once('error', reject);
    upload.once('finish', () => resolve());
    upload.end(buffer);
  });
  return upload.id;
}

/** File metadata (length / contentType) for a stored object, or null. */
async function getFileInfo(id) {
  try {
    const bucket = getBucket();
    const doc = await bucket.find({ _id: id }).next();
    if (!doc) return null;
    return {
      id: doc._id,
      length: doc.length,
      contentType: doc.contentType || 'application/octet-stream',
      filename: doc.filename || '',
    };
  } catch (_) {
    return null;
  }
}

/** Read a stored object back into a single Buffer, or null when missing. */
async function readBuffer(id) {
  const bucket = getBucket();
  return new Promise((resolve, reject) => {
    const chunks = [];
    const download = bucket.openDownloadStream(id);
    download.on('data', (chunk) => chunks.push(chunk));
    download.once('error', reject);
    download.once('end', () => resolve(Buffer.concat(chunks)));
  });
}

/** Best-effort delete of one stored object. Never throws. */
async function remove(id) {
  if (!id) return;
  try {
    await getBucket().delete(new mongoose.Types.ObjectId(String(id)));
  } catch (_) {
    /* already gone / invalid id — nothing to do */
  }
}

/** Best-effort delete of many objects. Never throws. */
async function removeMany(ids) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))];
  await Promise.all(unique.map((id) => remove(id)));
}

// --------------------------------------------------------------- signed URLs

/** Short HMAC signature binding the URL to the server secret. */
function signToken(id) {
  return crypto
    .createHmac('sha256', jwtSecret())
    .update(`media:${id}`)
    .digest('hex')
    .slice(0, 32);
}

/** Constant-time verification of a media token. */
function verifyToken(id, token) {
  if (!id || typeof token !== 'string' || token.length === 0) return false;
  const expected = signToken(id);
  if (expected.length !== token.length) return false;
  try {
    return crypto.timingSafeEqual(
      Buffer.from(expected, 'utf8'),
      Buffer.from(token, 'utf8')
    );
  } catch (_) {
    return false;
  }
}

/** Best-effort absolute base URL for the request that produced the media. */
function resolveBaseUrl(req) {
  const headers = (req && req.headers) || {};
  const first = (v) =>
    Array.isArray(v) ? v[0] : String(v || '').split(',')[0].trim();
  const host =
    first(headers['x-forwarded-host']) ||
    first(headers.host) ||
    (req && typeof req.get === 'function' ? req.get('host') : '') ||
    '';
  if (host) {
    const proto =
      first(headers['x-forwarded-proto']) ||
      (req && req.protocol) ||
      'https';
    return `${proto}://${host}`.replace(/\/+$/, '');
  }
  const configured = String(process.env.PUBLIC_BLOG_URL || '').trim();
  return configured.replace(/\/+$/, '');
}

/** Build the public, signed URL the apps fetch the media from. */
function buildMediaUrl(req, id) {
  const base = resolveBaseUrl(req);
  const path = `/api/media/${id}?t=${signToken(id)}`;
  return base ? `${base}${path}` : path;
}

/** Extract the GridFS id from a served media URL (or null). */
function extractMediaId(url) {
  if (typeof url !== 'string') return null;
  const match = /\/api\/media\/([a-f0-9]{24})(?:[?#]|$)/i.exec(url);
  return match ? match[1] : null;
}

/**
 * Given an incoming attachment value, store it in GridFS when it is an inline
 * base64 data URI and return the serving descriptor. Returns null when the
 * value is not a data URI (already a URL / empty), so callers can leave it.
 *
 * Throws an Error with `code === 'MEDIA_TOO_LARGE'` when the decoded payload
 * exceeds MAX_MEDIA_BYTES.
 */
async function ingestToGridFs(value, { req, filename, contentType } = {}) {
  if (!isDataUri(value)) return null;
  const parsed = parseDataUri(value);
  if (!parsed) return null;

  if (parsed.buffer.length > MAX_MEDIA_BYTES) {
    const err = new Error('MEDIA_TOO_LARGE');
    err.code = 'MEDIA_TOO_LARGE';
    err.size = parsed.buffer.length;
    err.limit = MAX_MEDIA_BYTES;
    throw err;
  }

  const mime = contentType || parsed.mime;
  const id = await saveBuffer(parsed.buffer, { filename, contentType: mime });

  return {
    id,
    size: parsed.buffer.length,
    mime,
    url: buildMediaUrl(req, id),
  };
}

module.exports = {
  BUCKET_NAME,
  MAX_MEDIA_BYTES,
  isDataUri,
  parseDataUri,
  saveBuffer,
  getFileInfo,
  readBuffer,
  remove,
  removeMany,
  signToken,
  verifyToken,
  buildMediaUrl,
  extractMediaId,
  ingestToGridFs,
};
