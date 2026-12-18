/**
 * Server-side privacy evaluation.
 *
 * The Flutter app stores the owner's choices on the device and syncs them here
 * so the SERVER can enforce them for other people (a client cannot hide your
 * profile photo from someone else's app on its own).
 *
 * One "audience" entry per capability:
 *   { audience: 'everybody' | 'contacts' | 'nobody',
 *     alwaysShare: [userId...],   // these people always see it
 *     neverShare:  [userId...] }  // these people never see it
 */
const { PrivateChat } = require('../models');

const AUDIENCE_EVERYBODY = 'everybody';
const AUDIENCE_CONTACTS = 'contacts';
const AUDIENCE_NOBODY = 'nobody';
const AUDIENCE_VALUES = [AUDIENCE_EVERYBODY, AUDIENCE_CONTACTS, AUDIENCE_NOBODY];

// Permissive default: before a user syncs, everyone sees what they always did.
const DEFAULT_AUDIENCE = AUDIENCE_EVERYBODY;

/** Every privacy capability the app exposes. */
const PRIVACY_KEYS = [
  'phoneNumber',
  'lastSeen',
  'profilePhoto',
  'forwardedMessages',
  'calls',
  'voiceMessages',
  'messages',
  'birthday',
  'gifts',
  'bio',
  'savedMusic',
  'invites',
];

function toIdString(value) {
  if (value === null || value === undefined) return '';
  return typeof value.toString === 'function' ? value.toString() : String(value);
}

function normalizeAudience(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return AUDIENCE_VALUES.includes(v) ? v : DEFAULT_AUDIENCE;
}

function normalizeIdList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const id = toIdString(item);
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function normalizeEntry(entry) {
  return {
    audience: normalizeAudience(entry && entry.audience),
    alwaysShare: normalizeIdList(entry && entry.alwaysShare),
    neverShare: normalizeIdList(entry && entry.neverShare),
  };
}

/** Normalize an entire privacy object (from a user doc or a request body). */
function normalizePrivacy(privacy) {
  const out = {};
  for (const key of PRIVACY_KEYS) out[key] = normalizeEntry(privacy && privacy[key]);
  out.blocked = normalizeIdList(privacy && privacy.blocked);
  return out;
}

/** Whether the owner of `privacy` has blocked `viewerId`. */
function isBlocked(privacy, viewerId) {
  const list = privacy && privacy.blocked;
  const vid = toIdString(viewerId);
  return !!vid && Array.isArray(list) && list.some((id) => toIdString(id) === vid);
}

/**
 * Decide whether `viewerId` may see the owner's capability `key`.
 * `isContact` means the viewer and owner share a 1:1 conversation (which is
 * what "My Contacts" means in this app).
 */
function canView(privacy, key, viewerId, options = {}) {
  const { isContact = false, isSelf = false } = options;
  if (isSelf) return true;

  const entry = normalizeEntry(privacy && privacy[key]);
  const vid = toIdString(viewerId);
  if (!vid) return entry.audience === AUDIENCE_EVERYBODY;
  if (isBlocked(privacy, vid)) return false;

  if (entry.neverShare.includes(vid)) return false;
  if (entry.alwaysShare.includes(vid)) return true;
  if (entry.audience === AUDIENCE_EVERYBODY) return true;
  if (entry.audience === AUDIENCE_CONTACTS) return !!isContact;
  return false; // nobody
}

/** Convenience: who can message / send voice notes to the owner. */
function canMessage(privacy, viewerId, { isContact = false, voice = false } = {}) {
  return canView(privacy, voice ? 'voiceMessages' : 'messages', viewerId, {
    isContact,
  });
}

/** Which of `candidateIds` share a 1:1 conversation with `userId`. */
async function contactIdsFor(userId, candidateIds = []) {
  const result = new Set();
  const uid = toIdString(userId);
  if (!uid || !PrivateChat || typeof PrivateChat.find !== 'function') return result;

  const candidates = candidateIds.map(toIdString).filter(Boolean);
  if (candidates.length === 0) return result;

  try {
    const query = PrivateChat.find({
      isGroup: { $ne: true },
      participants: uid,
    }).select('participants');
    const chats =
      typeof query.lean === 'function' ? await query.lean() : await query;
    if (!Array.isArray(chats)) return result;

    const wanted = new Set(candidates);
    for (const chat of chats) {
      for (const p of chat.participants || []) {
        const pid = toIdString(p);
        if (pid && pid !== uid && wanted.has(pid)) result.add(pid);
      }
    }
  } catch (_) {}
  return result;
}

/**
 * Redact a contact/profile payload according to the owner's privacy.
 * Mutates and returns `payload`. Only the fields backed by a real feature are
 * touched; identity (name/username) is always kept.
 */
function redactContactView(payload, privacy, viewerId, options = {}) {
  if (!payload) return payload;
  const opts = { isContact: true, ...options };
  const vid = toIdString(viewerId);

  const showPhoto = canView(privacy, 'profilePhoto', vid, opts);
  if (!showPhoto) {
    payload.avatarUrl = '';
    payload.profileColor = '';
    payload.emojiStatus = '';
    payload.realProfileColor = '';
    payload.realEmojiStatus = '';
    payload.photoHidden = true;
  }

  const showBio = canView(privacy, 'bio', vid, opts);
  if (!showBio) {
    payload.bio = '';
    payload.bioHidden = true;
  }

  const showLastSeen = canView(privacy, 'lastSeen', vid, opts);
  payload.lastSeenHidden = !showLastSeen;
  if (!showLastSeen) {
    payload.lastSeen = null;
    payload.isOnline = false;
    payload.onlineUntil = null;
    payload.onlineTtlMs = 0;
    payload.presenceUpdatedAt = null;
  }

  redactProfileFields(payload, privacy, vid, opts);

  return payload;
}

/**
 * Redact the extra profile fields (phone, birthday, saved music, gifts) that
 * are each backed by their own audience. Mutates and returns `payload`.
 */
function redactProfileFields(payload, privacy, viewerId, options = {}) {
  if (!payload) return payload;
  const opts = { isContact: true, ...options };
  const vid = toIdString(viewerId);

  if (!canView(privacy, 'phoneNumber', vid, opts)) {
    payload.phoneNumber = '';
    payload.phoneHidden = true;
  }
  if (!canView(privacy, 'birthday', vid, opts)) {
    payload.birthday = '';
    payload.birthdayHidden = true;
  }
  if (!canView(privacy, 'savedMusic', vid, opts)) {
    payload.savedMusic = [];
    payload.savedMusicHidden = true;
  }
  if (!canView(privacy, 'gifts', vid, opts)) {
    payload.gifts = [];
    payload.giftsHidden = true;
  }

  return payload;
}

/** Redact a presence payload (getMessages / SSE) using the owner's privacy. */
function redactPresence(payload, privacy, viewerId, options = {}) {
  if (!payload) return payload;
  if (canView(privacy, 'lastSeen', viewerId, options)) {
    return { ...payload, lastSeenHidden: false };
  }
  return {
    ...payload,
    isOnline: false,
    lastSeen: null,
    onlineUntil: null,
    onlineTtlMs: 0,
    lastSeenHidden: true,
  };
}

module.exports = {
  AUDIENCE_EVERYBODY,
  AUDIENCE_CONTACTS,
  AUDIENCE_NOBODY,
  AUDIENCE_VALUES,
  DEFAULT_AUDIENCE,
  PRIVACY_KEYS,
  normalizeAudience,
  normalizeEntry,
  normalizePrivacy,
  canView,
  canMessage,
  isBlocked,
  contactIdsFor,
  redactContactView,
  redactProfileFields,
  redactPresence,
  toIdString,
};
