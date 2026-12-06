/**
 * GET /api/media/:id?t=<signature>
 *
 * Streams a file stored in GridFS (see services/mediaService.js). Access is
 * granted by the HMAC signature in the `t` query parameter instead of the
 * Authorization header, because the Flutter app renders media through
 * Image.network / plain http GET calls that cannot attach a bearer token.
 */

const mongoose = require('mongoose');
const mediaService = require('../services/mediaService');

exports.serveMedia = async (req, res) => {
  try {
    const { id } = req.params;
    const token = (req.query && req.query.t) || '';

    if (!mongoose.Types.ObjectId.isValid(id) || !mediaService.verifyToken(id, token)) {
      return res.status(403).json({ error: 'This media link is invalid' });
    }

    const info = await mediaService.getFileInfo(new mongoose.Types.ObjectId(id));
    if (!info) {
      return res.status(404).json({ error: 'Media not found' });
    }

    const buffer = await mediaService.readBuffer(new mongoose.Types.ObjectId(id));

    res.set('Content-Type', info.contentType || 'application/octet-stream');
    // Private + cacheable: the URL is signed and stable, so the OS image cache
    // can reuse it, but shared proxies must not.
    res.set('Cache-Control', 'private, max-age=604800');
    res.set('Content-Length', String(buffer.length));
    return res.send(buffer);
  } catch (error) {
    console.error('[MediaController.serveMedia] Error:', error.message);
    return res.status(404).json({ error: 'Media not available' });
  }
};
