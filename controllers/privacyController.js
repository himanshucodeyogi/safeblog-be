/**
 * Privacy & security controls.
 *
 * - Ghost mode: never appear "online" (presence stays offline) while still
 *   letting away auto-reply answer incoming messages.
 * - Device sessions: list / revoke the devices signed in to the account.
 * - Panic wipe: erase the account's chat data, statuses, schedules and
 *   templates on demand (used by the wrong-PIN wipe scheduler).
 */
const { User } = require('../models');
const deviceSessionService = require('../services/deviceSessionService');
const presenceService = require('../services/presenceService');
const panicWipeService = require('../services/panicWipeService');
const privacyService = require('../services/privacyService');

function serializeSession(row, currentDeviceId) {
  return {
    id: row._id,
    deviceId: row.deviceId,
    name: row.name,
    platform: row.platform,
    ip: row.ip,
    lastSeenAt: row.lastSeenAt,
    createdAt: row.createdAt,
    isCurrent: !!currentDeviceId && row.deviceId === currentDeviceId,
  };
}

/** GET /api/chat/privacy */
exports.getPrivacy = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select(
      'ghostMode autoReplyEnabled autoReplyMessage panicWipeEnabled panicWipeDelayHours pendingWipeAt privacy'
    );
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.status(200).json({
      success: true,
      privacy: {
        ghostMode: !!user.ghostMode,
        autoReplyEnabled: !!user.autoReplyEnabled,
        panicWipeEnabled: !!user.panicWipeEnabled,
        panicWipeDelayHours: user.panicWipeDelayHours || 24,
        pendingWipeAt: user.pendingWipeAt || null,
        audiences: privacyService.normalizePrivacy(user.privacy),
      },
    });
  } catch (error) {
    console.error('[PrivacyController.getPrivacy] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** Merge an incoming privacy payload onto the stored document. */
function applyPrivacyPayload(currentPrivacy, body) {
  const merged = privacyService.normalizePrivacy(currentPrivacy);
  const incoming = body && typeof body === 'object' ? body : {};

  // Unified shape: { lastSeen: { audience, alwaysShare, neverShare }, … }
  if (incoming.privacy && typeof incoming.privacy === 'object') {
    for (const key of privacyService.PRIVACY_KEYS) {
      const entry = incoming.privacy[key];
      if (!entry || typeof entry !== 'object') continue;
      merged[key] = privacyService.normalizeEntry({
        audience: entry.audience ?? merged[key].audience,
        alwaysShare: entry.alwaysShare ?? merged[key].alwaysShare,
        neverShare: entry.neverShare ?? merged[key].neverShare,
      });
    }
  }

  // Convenience shape: audiences = { lastSeen: 'everybody' }
  if (incoming.audiences && typeof incoming.audiences === 'object') {
    for (const key of privacyService.PRIVACY_KEYS) {
      if (incoming.audiences[key] === undefined) continue;
      merged[key] = privacyService.normalizeEntry({
        ...merged[key],
        audience: incoming.audiences[key],
      });
    }
  }

  // Convenience shape: exceptions = { lastSeen: { alwaysShare, neverShare } }
  if (incoming.exceptions && typeof incoming.exceptions === 'object') {
    for (const key of privacyService.PRIVACY_KEYS) {
      const entry = incoming.exceptions[key];
      if (!entry || typeof entry !== 'object') continue;
      merged[key] = privacyService.normalizeEntry({
        audience: merged[key].audience,
        alwaysShare: entry.alwaysShare ?? merged[key].alwaysShare,
        neverShare: entry.neverShare ?? merged[key].neverShare,
      });
    }
  }

  return merged;
}

/** PATCH /api/chat/privacy { ghostMode?, panicWipe*, privacy? } */
exports.updatePrivacy = async (req, res) => {
  try {
    const { ghostMode, panicWipeEnabled, panicWipeDelayHours } = req.body || {};

    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    if (ghostMode !== undefined) user.ghostMode = !!ghostMode;
    if (panicWipeEnabled !== undefined) {
      user.panicWipeEnabled = !!panicWipeEnabled;
      // Turning the safety net off cancels any wipe already queued by a wrong
      // PIN, since the owner is telling us to stop scheduling wipes.
      if (!user.panicWipeEnabled) user.pendingWipeAt = null;
    }
    if (panicWipeDelayHours !== undefined) {
      const hours = Number(panicWipeDelayHours);
      if (Number.isFinite(hours)) {
        user.panicWipeDelayHours = Math.min(Math.max(hours, 1), 720);
      }
    }

    const hasPrivacyPatch =
      req.body &&
      (req.body.privacy || req.body.audiences || req.body.exceptions);
    if (hasPrivacyPatch) {
      const merged = applyPrivacyPayload(user.privacy, req.body);
      user.set('privacy', merged);
      user.markModified('privacy');
    }

    await user.save();

    // Turning ghost mode on hides you immediately instead of after the lease.
    if (ghostMode === true) {
      presenceService.markUserOffline(req.user.userId).catch(() => {});
    }

    res.status(200).json({
      success: true,
      privacy: {
        ghostMode: !!user.ghostMode,
        panicWipeEnabled: !!user.panicWipeEnabled,
        panicWipeDelayHours: user.panicWipeDelayHours || 24,
        pendingWipeAt: user.pendingWipeAt || null,
        audiences: privacyService.normalizePrivacy(user.privacy),
      },
    });
  } catch (error) {
    console.error('[PrivacyController.updatePrivacy] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** GET /api/chat/devices?deviceId=<current> */
exports.listDevices = async (req, res) => {
  try {
    const currentDeviceId = String(req.query.deviceId || '');
    const rows = await deviceSessionService.listDevices(req.user.userId);
    res.status(200).json({
      success: true,
      devices: rows.map((r) => serializeSession(r, currentDeviceId)),
    });
  } catch (error) {
    console.error('[PrivacyController.listDevices] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** DELETE /api/chat/devices/:id */
exports.revokeDevice = async (req, res) => {
  try {
    const ok = await deviceSessionService.revokeDevice(
      req.user.userId,
      req.params.id
    );
    if (!ok) return res.status(404).json({ error: 'Session not found' });
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('[PrivacyController.revokeDevice] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** POST /api/chat/devices/revoke-others { deviceId? } */
exports.revokeOthers = async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || '');
    const removed = await deviceSessionService.revokeOthers(
      req.user.userId,
      deviceId
    );
    res.status(200).json({ success: true, removed });
  } catch (error) {
    console.error('[PrivacyController.revokeOthers] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * POST /api/chat/panic-wipe { confirm: true }
 * Erases the caller's chat data, statuses, schedules and templates. The
 * account itself survives so the owner can keep using the app with a clean
 * slate (Thor Bot is re-provisioned afterwards).
 */
exports.panicWipe = async (req, res) => {
  try {
    if (req.body?.confirm !== true) {
      return res
        .status(400)
        .json({ error: 'Panic wipe requires { confirm: true }' });
    }
    const wiped = await panicWipeService.wipeAccount(req.user.userId, {
      notice:
        '🔥 Panic wipe complete. All conversations, messages, statuses and ' +
        'scheduled items tied to this account were erased.',
    });

    res.status(200).json({ success: true, wiped });
  } catch (error) {
    console.error('[PrivacyController.panicWipe] Error:', error);
    res.status(500).json({ error: error.message });
  }
};
