/**
 * Checks shared by every PIN sign-in: PIN reset requests and two-step
 * verification.
 */
const bcrypt = require('bcryptjs');
const { DeviceSession } = require('../models');

/** Compare against hashes that may be missing without throwing. */
async function matches(plain, hash) {
  return !!hash && bcrypt.compare(String(plain), hash);
}

/**
 * Which interface `pin` opens: 'SECRET', 'DECOY', 'RESET_PENDING' (a new PIN
 * whose waiting period has not ended) or null. A matured PIN reset is applied
 * here, the first time one of its new PINs is used.
 */
async function resolvePin(user, pin, now = new Date()) {
  if (await user.compareSafePin(pin)) return 'SECRET';
  if (await user.compareBlogPin(pin)) return 'DECOY';

  const reset = user.pendingPinReset;
  if (!reset || !reset.effectiveAt) return null;
  const isNewSafe = await matches(pin, reset.safePinHash);
  const isNewBlog = !isNewSafe && (await matches(pin, reset.blogPinHash));
  if (!isNewSafe && !isNewBlog) return null;
  if (new Date(reset.effectiveAt) > now) return 'RESET_PENDING';

  user.safePinHash = reset.safePinHash;
  user.blogPinHash = reset.blogPinHash;
  user.safePinEnc = reset.safePinEnc;
  user.blogPinEnc = reset.blogPinEnc;
  user.twoStepHash = null;
  user.pendingPinReset = null;
  await user.save();
  return isNewSafe ? 'SECRET' : 'DECOY';
}

/**
 * Two-step verification for a Safe PIN sign-in. Returns null when the sign-in
 * may continue, otherwise the error to send. A device that has passed once is
 * not asked again (until its session is removed).
 */
async function checkTwoStep(user, body = {}) {
  if (!user.twoStepHash) return null;
  const deviceId = String(body.deviceId || '').trim().slice(0, 128);
  if (deviceId) {
    const trusted = await DeviceSession.findOne({
      userId: user._id,
      deviceId,
      revokedAt: null,
      twoStepPassedAt: { $ne: null },
    }).select('_id');
    if (trusted) return null;
  }
  const password = body.twoStepPassword;
  if (!password) {
    return {
      code: 'TWO_STEP_REQUIRED',
      error: 'Enter your two-step verification password.',
    };
  }
  if (!(await matches(password, user.twoStepHash))) {
    return {
      code: 'TWO_STEP_INVALID',
      error: 'Wrong two-step verification password.',
    };
  }
  return null;
}

/** Remember that this device signed in to the private side. */
async function trustDevice(userId, deviceId) {
  const id = String(deviceId || '').trim().slice(0, 128);
  if (!id || typeof DeviceSession.updateOne !== 'function') return;
  try {
    await DeviceSession.updateOne(
      { userId, deviceId: id },
      { $set: { twoStepPassedAt: new Date(), revokedAt: null } },
      { upsert: true }
    );
  } catch (_) {}
}

module.exports = { resolvePin, checkTwoStep, trustDevice };
