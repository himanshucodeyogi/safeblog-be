const mongoose = require('mongoose');

/**
 * Device sessions.
 *
 * One row per device that has signed in to an account. Used by the Privacy &
 * Security → Devices screen and to raise a "new login" alert (delivered as a
 * Thor Bot message) when an unrecognised device signs in.
 */
const deviceSessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    // Stable client-generated id (stored on the device). Falls back to a
    // derived fingerprint when an older client does not send one.
    deviceId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    name: {
      type: String,
      trim: true,
      default: 'Unknown device',
      maxlength: 80,
    },
    platform: {
      type: String,
      trim: true,
      default: '',
      maxlength: 40,
    },
    ip: {
      type: String,
      trim: true,
      default: '',
      maxlength: 64,
    },
    userAgent: {
      type: String,
      trim: true,
      default: '',
      maxlength: 400,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    // FCM registration token for THIS device. Telegram-style delivery sends a
    // message/call push to every device row of the recipient, so signing in on
    // a second phone no longer replaces the first phone's token.
    fcmToken: {
      type: String,
      default: '',
      index: true,
    },
    // Set once this device has signed in with the Safe PIN (and the two-step
    // password, if any). A Blog PIN sign-in never sets it.
    twoStepPassedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

// One live-ish row per user+device. Revoked rows are re-activated instead of
// duplicated, so this stays unique.
deviceSessionSchema.index({ userId: 1, deviceId: 1 }, { unique: true });

module.exports = mongoose.model('DeviceSession', deviceSessionSchema);