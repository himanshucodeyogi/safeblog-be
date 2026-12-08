/**
 * Device sessions + new-login alerts.
 *
 * A row is recorded every time an account signs in (PIN gate / Google). When a
 * device that has never been seen before signs in, the owner gets a Thor Bot
 * alert so a stolen-password login cannot go unnoticed.
 */
const crypto = require('crypto');
const { DeviceSession } = require('../models');
const botService = require('./botService');

function fingerprint({ platform, userAgent, ip }) {
  return crypto
    .createHash('sha256')
    .update(`${platform || ''}|${userAgent || ''}|${ip || ''}`)
    .digest('hex')
    .slice(0, 40);
}

function describe(platform) {
  const p = String(platform || '').toLowerCase();
  if (p.includes('android')) return 'Android device';
  if (p.includes('ios') || p.includes('iphone')) return 'iPhone';
  if (p.includes('ipad')) return 'iPad';
  if (p.includes('windows')) return 'Windows PC';
  if (p.includes('mac')) return 'Mac';
  if (p.includes('linux')) return 'Linux device';
  if (p.includes('web')) return 'Web browser';
  return 'Device';
}

/**
 * Record/refresh a device session. Returns `{ session, isNew }` or null.
 * Never throws.
 */
async function recordLogin({
  userId,
  deviceId,
  name,
  platform,
  ip,
  userAgent,
} = {}) {
  if (!userId) return null;
  try {
    const p = String(platform || '').trim().slice(0, 40);
    const ua = String(userAgent || '').trim().slice(0, 400);
    const ipStr = String(ip || '').trim().slice(0, 64);
    const id =
      String(deviceId || '').trim().slice(0, 128) ||
      fingerprint({ platform: p, userAgent: ua, ip: ipStr });
    const deviceName =
      String(name || '').trim().slice(0, 80) || describe(p);
    const now = new Date();

    const existingCount = await DeviceSession.countDocuments({ userId });

    let session = await DeviceSession.findOne({ userId, deviceId: id });
    let isNew = false;

    if (session) {
      session.lastSeenAt = now;
      session.name = deviceName;
      session.platform = p;
      session.ip = ipStr;
      session.userAgent = ua;
      session.revokedAt = null;
      await session.save();
    } else {
      session = await DeviceSession.create({
        userId,
        deviceId: id,
        name: deviceName,
        platform: p,
        ip: ipStr,
        userAgent: ua,
        lastSeenAt: now,
      });
      // Only alert when the account already had at least one session — the
      // very first login is never "suspicious".
      isNew = existingCount > 0;
    }

    if (isNew) {
      const when = now.toISOString().replace('T', ' ').slice(0, 16);
      botService
        .sendBotNotice(
          userId,
          `🔐 New login detected\n\n${deviceName}\n${when} UTC\n\n` +
            "If this wasn't you, open Privacy & Security → Devices, remove the " +
            'session and change your PINs.',
          { preview: '🔐 New login detected', fcmTitle: 'Safe Blog' }
        )
        .catch(() => {});
    }

    return { session, isNew };
  } catch (err) {
    console.error('[DeviceSession.recordLogin] Error:', err.message);
    return null;
  }
}

/** All sessions for a user, newest activity first. */
async function listDevices(userId) {
  if (!userId) return [];
  try {
    const rows = await DeviceSession.find({ userId })
      .sort({ lastSeenAt: -1 })
      .lean();
    return rows;
  } catch (_) {
    return [];
  }
}

/** Revoke one session (scoped to the owner). Returns true when removed. */
async function revokeDevice(userId, sessionId) {
  if (!userId || !sessionId) return false;
  try {
    const res = await DeviceSession.deleteOne({ _id: sessionId, userId });
    return !!(res && res.deletedCount);
  } catch (_) {
    return false;
  }
}

/** Revoke every session except the caller's current device. */
async function revokeOthers(userId, currentDeviceId) {
  if (!userId) return 0;
  try {
    const filter = { userId };
    if (currentDeviceId) filter.deviceId = { $ne: currentDeviceId };
    const res = await DeviceSession.deleteMany(filter);
    return (res && res.deletedCount) || 0;
  } catch (_) {
    return 0;
  }
}

module.exports = {
  recordLogin,
  listDevices,
  revokeDevice,
  revokeOthers,
  describe,
  fingerprint,
};
