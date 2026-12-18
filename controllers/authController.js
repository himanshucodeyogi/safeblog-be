const { User, DeviceSession } = require('../models');
const { generateToken } = require('../middleware/auth');
const { encryptPin } = require('../services/pinVault');
const botService = require('../services/botService');
const accountActivity = require('../services/accountActivity');
const loginGuards = require('../services/loginGuards');
const mediaService = require('../services/mediaService');
const deviceSessionService = require('../services/deviceSessionService');
const accountDeletionService = require('../services/accountDeletionService');

/** Best-effort device-session tracking for new-login alerts. */
function trackDevice(req, userId) {
  accountActivity.touch(userId);
  const body = req.body || {};
  const ua = req.headers ? req.headers['user-agent'] || '' : '';
  return deviceSessionService
    .recordLogin({
      userId,
      deviceId: body.deviceId,
      name: body.deviceName,
      platform: body.platform,
      ip: (req.ip || '').toString(),
      userAgent: ua,
    })
    .catch(() => {});
}

// Wrong PINs before a panic wipe is armed (a single typo must never queue one).
const PANIC_WIPE_FAIL_THRESHOLD = 3;
// A duress unlock is a burst of misses in one sitting. Older misses (a typo
// last month) must not accumulate into a wipe, so the streak expires.
const PANIC_WIPE_WINDOW_MS = 15 * 60 * 1000;

// PIN brute-force protection. A 4-digit PIN is only 10,000 combinations, so an
// unthrottled `/verify-pin` is guessable in minutes. The counter lives on the
// user document so the limit also holds across serverless instances and
// Cloudflare nodes (an in-memory Map would reset with every cold start).
const PIN_RATE_WINDOW_MS = 10 * 60 * 1000;
const PIN_RATE_MAX_FAILS = 8;
const PIN_RATE_LOCKOUT_MS = 15 * 60 * 1000;

/** Remaining attempts / lockout for this account. */
function pinRateStatus(user, now = Date.now()) {
  const lockedUntil = user.pinLockedUntil
    ? new Date(user.pinLockedUntil).getTime()
    : 0;
  if (lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((lockedUntil - now) / 1000),
    };
  }
  const windowStart = user.pinFailWindowStart
    ? new Date(user.pinFailWindowStart).getTime()
    : 0;
  const count = Number(user.pinFailWindowCount || 0);
  if (!windowStart || now - windowStart > PIN_RATE_WINDOW_MS) {
    return { allowed: true, count: 0, windowStart: now };
  }
  if (count >= PIN_RATE_MAX_FAILS) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil(PIN_RATE_LOCKOUT_MS / 1000),
    };
  }
  return { allowed: true, count, windowStart };
}

/** 429 payload shared by every PIN sign-in path. */
function rateLimitedResponse(res, status) {
  const minutes = Math.max(1, Math.ceil((status.retryAfterSec || 60) / 60));
  return res.status(429).json({
    error: `Too many incorrect PIN attempts. Try again in ${minutes} minute${
      minutes === 1 ? '' : 's'
    }.`,
    code: 'RATE_LIMITED',
    retryAfterSec: status.retryAfterSec || 60,
  });
}

/** Count one wrong PIN toward the lockout window. Best-effort, never throws. */
async function recordPinFailure(user) {
  if (!user) return;
  try {
    const now = Date.now();
    const status = pinRateStatus(user, now);
    const windowStart = status.windowStart || now;
    const count = (status.count || 0) + 1;
    const update = {
      pinFailWindowStart: new Date(windowStart),
      pinFailWindowCount: count,
    };
    if (count >= PIN_RATE_MAX_FAILS) {
      update.pinLockedUntil = new Date(now + PIN_RATE_LOCKOUT_MS);
      update.pinFailWindowCount = 0;
      update.pinFailWindowStart = null;
    }
    await User.updateOne({ _id: user._id }, { $set: update });
  } catch (_) {}
}

/**
 * Register a wrong PIN. After [PANIC_WIPE_FAIL_THRESHOLD] misses in one short
 * window — from a device this account has actually used — queue a data wipe
 * for `panicWipeDelayHours` later. Best-effort, never throws.
 *
 * The device check matters: without it, anyone who knows a username could
 * erase that person's data by typing three wrong PINs.
 */
async function registerWrongPin(user, req) {
  if (!user || !user.panicWipeEnabled) return;

  // Only a device that has signed in before can arm the destructive wipe.
  const deviceId = String(req?.body?.deviceId || '').trim().slice(0, 128);
  if (!deviceId) return;
  try {
    const knownDevice = await DeviceSession.exists({
      userId: user._id,
      deviceId,
      revokedAt: null,
    });
    if (!knownDevice) return;
  } catch (_) {
    return;
  }

  try {
    const now = new Date();
    const fresh = await User.findOneAndUpdate(
      { _id: user._id },
      { $inc: { panicWipeFailCount: 1 } },
      { new: true }
    ).select(
      'panicWipeFailCount panicWipeDelayHours pendingWipeAt panicWipeFirstFailAt'
    );
    if (!fresh) return;

    const firstFailAt = fresh.panicWipeFirstFailAt
      ? new Date(fresh.panicWipeFirstFailAt)
      : null;
    if (!firstFailAt || now - firstFailAt > PANIC_WIPE_WINDOW_MS) {
      // Stale streak: start a new window instead of carrying old typos over.
      await User.updateOne(
        { _id: user._id },
        { $set: { panicWipeFirstFailAt: now, panicWipeFailCount: 1 } }
      ).catch(() => {});
      return;
    }

    const fails = fresh.panicWipeFailCount || 0;
    if (fails < PANIC_WIPE_FAIL_THRESHOLD || fresh.pendingWipeAt) return;

    const hours = Math.min(Math.max(fresh.panicWipeDelayHours || 24, 1), 720);
    await User.updateOne(
      { _id: user._id, pendingWipeAt: null },
      { $set: { pendingWipeAt: new Date(Date.now() + hours * 3600 * 1000) } }
    ).catch(() => {});
    botService
      .sendBotNotice(
        user._id,
        `⚠️ ${fails} wrong PIN attempts detected.\n\n` +
          `If this wasn't you, sign in with your Safe PIN within ${hours} ` +
          'hours to cancel the scheduled panic wipe. Until then, all chat ' +
          'data will be erased automatically.',
        { preview: '⚠️ Wrong PIN detected', fcmTitle: 'Safe Blog' }
      )
      .catch(() => {});
  } catch (_) {}
}

/** Clear the wrong-PIN counter / queued wipe after a successful sign-in. */
async function clearPanicWipe(user) {
  if (!user) return;
  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        panicWipeFailCount: 0,
        panicWipeFirstFailAt: null,
        pendingWipeAt: null,
        pendingPinReset: null,
        // A successful sign-in also clears the brute-force lockout.
        pinFailWindowStart: null,
        pinFailWindowCount: 0,
        pinLockedUntil: null,
      },
    }
  ).catch(() => {});
}

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;

if (!GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.includes('your_google_client_id_here')) {
  console.warn(
    '[AuthController] WARNING: GOOGLE_CLIENT_ID is not configured. Real Google ID token verification will fail. '
    + 'Set GOOGLE_CLIENT_ID in .env (your Google OAuth Web Client ID ending in .apps.googleusercontent.com).'
  );
}

// Lazily built so a Workers bundle without google-auth-library support still
// loads this module — googleAuth then falls back to Google's tokeninfo REST
// endpoint (same verification, plain fetch).
let googleClient = null;
let googleClientTried = false;
function getGoogleClient() {
  if (googleClient || googleClientTried) return googleClient;
  googleClientTried = true;
  try {
    const { OAuth2Client } = require('google-auth-library');
    googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);
  } catch (err) {
    console.warn('[AuthController] google-auth-library unavailable, using tokeninfo fallback:', err.message);
    googleClient = null;
  }
  return googleClient;
}

/**
 * Fetch with a timeout so Google's endpoints cannot hang a serverless invocation forever.
 */
function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal })
    .then((res) => {
      clearTimeout(timer);
      return res;
    })
    .catch((err) => {
      clearTimeout(timer);
      throw err;
    });
}

// Telegram-style profile palette (must stay in sync with the Flutter app).
const PROFILE_COLOR_KEYS = [
  'coral', 'amber', 'violet', 'emerald', 'cyan', 'sky', 'rose', 'teal',
];

const publicUser = (user) => ({
  id: user._id,
  email: user.email,
  username: user.username,
  displayName: user.displayName,
  avatarUrl: user.avatarUrl || '',
  bio: user.bio || '',
  profileColor: user.profileColor || '',
  emojiStatus: user.emojiStatus || '',
  phoneNumber: user.phoneNumber || '',
  birthday: user.birthday || '',
  savedMusic: Array.isArray(user.savedMusic) ? user.savedMusic : [],
  streakCount: user.streakCount || 0,
  followersCount: user.followers?.length || 0,
  followingCount: user.following?.length || 0,
});

const PIN_RESET_DELAY_HOURS = 24;

const resetPendingResponse = (res, user) =>
  res.status(403).json({
    code: 'PIN_RESET_PENDING',
    error: 'Your new PINs are not active yet. Try again after the waiting period.',
    effectiveAt: user.pendingPinReset.effectiveAt,
  });

const normalizePin = (pin) => (pin === undefined || pin === null ? '' : String(pin).trim());
const isValidPin = (pin) => /^\d{4}$/.test(normalizePin(pin));
const isValidUsername = (username) => /^[a-zA-Z0-9_]{3,30}$/.test(username);
const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const isValidBirthday = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) || /^\d{2}-\d{2}$/.test(value);

/**
 * Register a new user with Dual-PIN setup
 * POST /api/auth/register
 */
exports.register = async (req, res) => {
  try {
    const { email, username, displayName, bio, blogPin, safePin, avatarUrl } = req.body;

    if (!email || !username || !blogPin || !safePin) {
      return res.status(400).json({
        error: 'Email, username, blog PIN, and safe PIN are all required',
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const normalizedUsername = username.trim().toLowerCase();

    if (!isValidEmail(normalizedEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }

    if (!isValidUsername(normalizedUsername)) {
      return res.status(400).json({
        error: 'Username must be 3-30 characters and can only contain letters, numbers, and underscores',
      });
    }

    if (!isValidPin(blogPin) || !isValidPin(safePin)) {
      return res.status(400).json({ error: 'Both PINs must be exactly 4 digits' });
    }

    const normalizedBlogPin = normalizePin(blogPin);
    const normalizedSafePin = normalizePin(safePin);

    if (normalizedBlogPin === normalizedSafePin) {
      return res.status(400).json({
        error: 'Blog PIN and Safe PIN must be different for stealth routing to function',
      });
    }

    // Check if email or username already exists
    const existing = await User.findOne({
      $or: [{ email: normalizedEmail }, { username: normalizedUsername }],
    });

    if (existing) {
      const field = existing.email === normalizedEmail ? 'Email' : 'Username';
      return res.status(409).json({ error: `${field} is already registered` });
    }

    // Hash both PINs + store AES-256-GCM encrypted copy for personal console
    const blogPinHash = await User.hashPin(normalizedBlogPin);
    const safePinHash = await User.hashPin(normalizedSafePin);
    const blogPinEnc = encryptPin(normalizedBlogPin);
    const safePinEnc = encryptPin(normalizedSafePin);

    const user = await User.create({
      email: normalizedEmail,
      username: normalizedUsername,
      displayName: displayName || username,
      avatarUrl: avatarUrl || '',
      bio: bio || '',
      blogPinHash,
      safePinHash,
      blogPinEnc,
      safePinEnc,
    });

    // Every account gets its own Thor Bot assistant. Best-effort so a bot
    // provisioning hiccup never blocks account creation (it is retried lazily
    // the first time the chat list loads).
    try {
      await botService.getOrCreateBotForUser(user._id);
    } catch (botErr) {
      console.error('[AuthController.register] Thor Bot provisioning failed:', botErr.message);
    }

    // Default to Decoy mode token on registration
    const token = generateToken({
      userId: user._id,
      mode: 'DECOY',
      email: user.email,
      username: user.username,
    });

    trackDevice(req, user._id);

    res.status(201).json({
      success: true,
      message: 'Account created successfully with stealth Dual-PIN setup',
      token,
      mode: 'DECOY',
      requiresPin: false,
      user: publicUser(user),
    });
  } catch (error) {
    console.error('[AuthController.register] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Dual-PIN Gatekeeper Universal Lock Screen Router
 * POST /api/auth/verify-pin
 *
 * Checks entered PIN:
 * - If matches Safe PIN -> returns mode: 'SECRET', routes to Private Chat
 * - If matches Blog PIN -> returns mode: 'DECOY', routes to Decoy Blog
 * - If neither -> 401 Unauthorized
 */
exports.verifyPin = async (req, res) => {
  try {
    const { identifier, pin } = req.body;

    if (!identifier || !pin) {
      return res.status(400).json({
        error: 'Identifier (email/username) and PIN are required',
      });
    }

    const normalizedIdentifier = String(identifier).trim().toLowerCase();
    const normalizedPin = String(pin).trim();

    let user = await User.findOne({
      $or: [
        { email: normalizedIdentifier },
        { username: normalizedIdentifier },
      ],
    }).select('+blogPinHash +safePinHash +blogPinEnc +safePinEnc +panicWipeFailCount +twoStepHash +pendingPinReset');

    if (!user) {
      return res.status(404).json({
        error: `User "${identifier}" not found. Tap "Set up new account" below.`,
        code: 'USER_NOT_FOUND',
      });
    }

    // Brute-force guard: check BEFORE comparing the PIN (a 4-digit space is
    // only 10,000 guesses).
    const pinRate = pinRateStatus(user);
    if (!pinRate.allowed) return rateLimitedResponse(res, pinRate);

    const pinMode = await loginGuards.resolvePin(user, normalizedPin);
    if (pinMode === 'RESET_PENDING') return resetPendingResponse(res, user);

    // 1. Check Secret Safe PIN (Routes to Private Chat)
    if (pinMode === 'SECRET') {
      const twoStepError = await loginGuards.checkTwoStep(user, req.body);
      if (twoStepError) {
        if (twoStepError.code === 'TWO_STEP_INVALID') {
          await registerWrongPin(user, req);
          await recordPinFailure(user);
        }
        return res.status(401).json(twoStepError);
      }
      if (!user.safePinEnc) {
        user.safePinEnc = encryptPin(normalizedPin);
        await user.save().catch(() => {});
      }
      const secretToken = generateToken({
        userId: user._id,
        mode: 'SECRET',
        email: user.email,
        username: user.username,
      });
      const decoyToken = generateToken({
        userId: user._id,
        mode: 'DECOY',
        email: user.email,
        username: user.username,
      });

      await trackDevice(req, user._id);
      await loginGuards.trustDevice(user._id, req.body.deviceId);
      await clearPanicWipe(user);

      return res.status(200).json({
        success: true,
        mode: 'SECRET',
        route: '/secret/chat',
        syncAnimationDurationMs: 1500, // Minimum duration of the disguised sync screen (real data sync runs in parallel)
        requiresPin: false,
        token: secretToken,
        decoyToken,
        user: publicUser(user),
      });
    }

    // 2. Check Decoy Blog PIN (Routes to Decoy Safe Blog)
    if (pinMode === 'DECOY') {
      if (!user.blogPinEnc) {
        user.blogPinEnc = encryptPin(normalizedPin);
        await user.save().catch(() => {});
      }
      const decoyToken = generateToken({
        userId: user._id,
        mode: 'DECOY',
        email: user.email,
        username: user.username,
      });

      trackDevice(req, user._id);
      await clearPanicWipe(user);

      return res.status(200).json({
        success: true,
        mode: 'DECOY',
        route: '/decoy/blog',
        requiresPin: false,
        token: decoyToken,
        user: publicUser(user),
      });
    }

    // Neither PIN matched — count the miss and maybe arm the panic wipe.
    await registerWrongPin(user, req);
    await recordPinFailure(user);
    return res.status(401).json({
      error: 'Incorrect PIN entered. Please try again.',
      code: 'INVALID_PIN',
    });
  } catch (error) {
    console.error('[AuthController.verifyPin] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Debug endpoint: Check Google OAuth config status
 * GET /api/auth/google-debug
 */
exports.googleDebug = async (req, res) => {
  res.status(200).json({
    googleClientIdConfigured: Boolean(GOOGLE_CLIENT_ID && !GOOGLE_CLIENT_ID.includes('your_google_client_id_here')),
    googleClientId: GOOGLE_CLIENT_ID || null,
    nodeEnv: process.env.NODE_ENV,
    message: 'If googleClientIdConfigured is false, set GOOGLE_CLIENT_ID in .env and Vercel Environment Variables.',
  });
};

/**
 * Google OAuth 2.0 Verification & Registration
 * POST /api/auth/google
 */
exports.googleAuth = async (req, res) => {
  try {
    const { idToken, accessToken, blogPin, safePin, username, pin } = req.body;

    let payload = null;
    let verificationMethod = null;

    // 1. Try googleClient.verifyIdToken if idToken is supplied (primary path)
    const client = getGoogleClient();
    if (idToken && client) {
      try {
        const ticket = await client.verifyIdToken({
          idToken,
          audience: GOOGLE_CLIENT_ID,
        });
        payload = ticket.getPayload();
        verificationMethod = 'idToken';
      } catch (err) {
        // Fallback: Verify via Google's tokeninfo API directly (useful during client ID transition / audience mismatch)
        try {
          const verifyRes = await fetchWithTimeout(
            `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
          );
          if (verifyRes.ok) {
            const tokeninfo = await verifyRes.json();
            // Only accept tokeninfo if it was issued to/for our client (defense against foreign tokens)
            if (tokeninfo.audience === GOOGLE_CLIENT_ID || tokeninfo.issued_to === GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_ID) {
              payload = tokeninfo;
              verificationMethod = 'tokeninfo';
            } else {
              console.warn('[AuthController.googleAuth] tokeninfo audience did not match GOOGLE_CLIENT_ID');
            }
          }
        } catch (_) {}
        if (!payload) {
          console.warn('[AuthController.googleAuth] Google ID token verification failed:', err.message);
        }
      }
    }

    // 2. Try accessToken with Google UserInfo endpoint
    if (!payload && accessToken) {
      try {
        const userInfoRes = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (userInfoRes.ok) {
          payload = await userInfoRes.json();
          verificationMethod = 'accessToken';
        }
      } catch (_) {}
    }

    // 3. Local development only: trust the profile sent by the client. Off unless
    // ALLOW_INSECURE_GOOGLE_FALLBACK=true — never enable it on a real server.
    // WARNING: This is insecure. Only use for development or when real token verification is broken.
    if (
      !payload &&
      process.env.ALLOW_INSECURE_GOOGLE_FALLBACK === 'true' &&
      (req.body.email || req.body.googleId || req.body.mockGooglePayload)
    ) {
      console.warn('[AuthController.googleAuth] Using insecure profile-fallback - real Google token verification failed!');
      const mock = req.body.mockGooglePayload || {};
      payload = {
        sub: req.body.googleId || mock.sub || `google_${Date.now()}`,
        email: req.body.email || mock.email,
        name: req.body.displayName || req.body.name || mock.name || '',
        picture: req.body.photoUrl || req.body.picture || mock.picture || '',
      };
      verificationMethod = 'profile-fallback';
    }

    if (!payload || !payload.email) {
      return res.status(400).json({
        error: 'Valid Google ID token, access token, or Google profile email is required',
        code: 'GOOGLE_VERIFICATION_FAILED',
        detail: idToken ? 'Google ID token verification failed. Check GOOGLE_CLIENT_ID and Flutter serverClientId match.' : 'No Google credentials provided',
      });
    }

    const googleId = payload.sub || payload.id || null;
    const email = String(payload.email).trim().toLowerCase();
    const name = payload.name || payload.displayName || '';
    const picture = payload.picture || payload.photoUrl || '';
    const normalizedPin = normalizePin(pin);

    console.log(`[AuthController.googleAuth] Google identity verified via ${verificationMethod}: ${email}`);

    let user = await User.findOne(
      googleId ? { $or: [{ googleId }, { email }] } : { email }
    ).select('+blogPinHash +safePinHash +blogPinEnc +safePinEnc +twoStepHash +pendingPinReset');

    // Existing user
    if (user) {
      if (!user.googleId && googleId) {
        user.googleId = googleId;
        await user.save();
      }

      // If user supplied a PIN to unlock
      if (normalizedPin) {
        const pinRate = pinRateStatus(user);
        if (!pinRate.allowed) return rateLimitedResponse(res, pinRate);

        const pinMode = await loginGuards.resolvePin(user, normalizedPin);
        if (pinMode === 'RESET_PENDING') return resetPendingResponse(res, user);
        if (pinMode === 'SECRET') {
          const twoStepError = await loginGuards.checkTwoStep(user, req.body);
          if (twoStepError) {
            if (twoStepError.code === 'TWO_STEP_INVALID') {
              await registerWrongPin(user, req);
              await recordPinFailure(user);
            }
            return res.status(401).json(twoStepError);
          }
          if (!user.safePinEnc) {
            user.safePinEnc = encryptPin(normalizedPin);
            await user.save().catch(() => {});
          }
          const secretToken = generateToken({
            userId: user._id,
            mode: 'SECRET',
            email: user.email,
            username: user.username,
          });
          const decoyToken = generateToken({
            userId: user._id,
            mode: 'DECOY',
            email: user.email,
            username: user.username,
          });
          await trackDevice(req, user._id);
          await loginGuards.trustDevice(user._id, req.body.deviceId);
          await clearPanicWipe(user);
          return res.status(200).json({
            success: true,
            mode: 'SECRET',
            route: '/secret/chat',
            requiresPin: false,
            token: secretToken,
            decoyToken,
            verificationMethod,
            user: publicUser(user),
          });
        }

        if (pinMode === 'DECOY') {
          if (!user.blogPinEnc) {
            user.blogPinEnc = encryptPin(normalizedPin);
            await user.save().catch(() => {});
          }
          const decoyToken = generateToken({
            userId: user._id,
            mode: 'DECOY',
            email: user.email,
            username: user.username,
          });
          trackDevice(req, user._id);
          await clearPanicWipe(user);
          return res.status(200).json({
            success: true,
            mode: 'DECOY',
            route: '/decoy/blog',
            requiresPin: false,
            token: decoyToken,
            verificationMethod,
            user: publicUser(user),
          });
        }

        await registerWrongPin(user, req);
        await recordPinFailure(user);
        return res.status(401).json({
          error: 'Incorrect PIN entered.',
          code: 'INVALID_PIN',
        });
      }

      // Google only verifies identity. Do not issue a session token until the
      // user unlocks the app with one of their two PINs.
      return res.status(200).json({
        success: true,
        userExists: true,
        requiresPin: true,
        message: 'Google account verified. Enter your PIN to continue.',
        googleData: { email, name, picture, googleId },
        verificationMethod,
        user: publicUser(user),
      });
    }

    // New User: requires PIN setup
    if (!blogPin || !safePin) {
      return res.status(200).json({
        success: true,
        userExists: false,
        requiresPinSetup: true,
        message: 'Google account verified. Set up your dual PINs to finish.',
        googleData: { email, name, picture, googleId },
        verificationMethod,
      });
    }

    if (!isValidPin(blogPin) || !isValidPin(safePin)) {
      return res.status(400).json({
        error: 'Both PINs must be exactly 4 digits',
      });
    }

    const normalizedBlogPin = normalizePin(blogPin);
    const normalizedSafePin = normalizePin(safePin);

    if (normalizedBlogPin === normalizedSafePin) {
      return res.status(400).json({
        error: 'Blog PIN and Safe PIN must be different',
      });
    }

    const providedUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';

    if (providedUsername && !isValidUsername(providedUsername)) {
      return res.status(400).json({
        error: 'Username must be 3-30 characters and can only contain letters, numbers, and underscores',
      });
    }

    const emailBase = email.split('@')[0].replace(/[^a-z0-9_]/g, '').slice(0, 24);
    const fallbackUsername = emailBase.length >= 3
      ? emailBase
      : `${emailBase || 'user'}${Math.floor(100 + Math.random() * 900)}`;
    const baseUsername = providedUsername || fallbackUsername;

    let generatedUsername = baseUsername;
    if (await User.exists({ username: generatedUsername })) {
      if (providedUsername) {
        return res.status(409).json({
          error: 'Username is already taken. Please choose another one.',
        });
      }

      // Auto-generated usernames should never block Google sign-up.
      generatedUsername = `${baseUsername.slice(0, 20)}${Math.floor(1000 + Math.random() * 9000)}`;
    }
    const blogPinHash = await User.hashPin(normalizedBlogPin);
    const safePinHash = await User.hashPin(normalizedSafePin);

    const userData = {
      email,
      username: generatedUsername,
      displayName: name || generatedUsername,
      avatarUrl: picture || '',
      blogPinHash,
      safePinHash,
      blogPinEnc: encryptPin(normalizedBlogPin),
      safePinEnc: encryptPin(normalizedSafePin),
    };
    if (googleId) userData.googleId = googleId;

    try {
      user = await User.create(userData);
    } catch (err) {
      if (err && err.code === 11000) {
        return res.status(409).json({
          error: 'This email or username is already registered. Please sign in instead.',
        });
      }
      throw err;
    }

    // Every account gets its own Thor Bot assistant (best-effort).
    try {
      await botService.getOrCreateBotForUser(user._id);
    } catch (botErr) {
      console.error('[AuthController.googleAuth] Thor Bot provisioning failed:', botErr.message);
    }

    const token = generateToken({
      userId: user._id,
      mode: 'DECOY',
      email: user.email,
      username: user.username,
    });

    res.status(201).json({
      success: true,
      message: 'User registered with Google OAuth and Dual PINs configured',
      token,
      mode: 'DECOY',
      requiresPin: false,
      verificationMethod,
      user: publicUser(user),
    });
  } catch (error) {
    console.error('[AuthController.googleAuth] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get current authenticated user profile & active mode
 * GET /api/auth/me
 */
exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId)
      .populate('followers', 'username displayName avatarUrl')
      .populate('following', 'username displayName avatarUrl');

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.status(200).json({
      success: true,
      mode: req.user.mode,
      user: {
        id: user._id,
        email: user.email,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        bio: user.bio,
        profileColor: user.profileColor || '',
        emojiStatus: user.emojiStatus || '',
        streakCount: user.streakCount,
        followersCount: user.followersCount,
        followingCount: user.followingCount,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Update own profile (Telegram-style "Edit Profile")
 * PUT /api/auth/profile
 * Body (all optional, only provided fields change):
 *   { username, displayName, bio, avatarUrl, profileColor, emojiStatus }
 * Changes are global — everyone you chat with sees the updated name, photo,
 * color and emoji status in chat lists and conversation headers.
 * `username` must be unique (3-30 chars, letters/numbers/underscores) and is
 * also one of the two login identifiers (email or username) for the PIN gate.
 */
exports.updateProfile = async (req, res) => {
  try {
    const { username, displayName, bio, avatarUrl, profileColor, emojiStatus, phoneNumber, birthday, savedMusic } = req.body || {};

    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (username !== undefined) {
      const normalizedUsername = String(username).trim().toLowerCase();
      if (!isValidUsername(normalizedUsername)) {
        return res.status(400).json({
          error: 'Username must be 3-30 characters and can only contain letters, numbers, and underscores',
        });
      }
      if (normalizedUsername !== user.username) {
        const taken = await User.findOne({ username: normalizedUsername }).select('_id');
        if (taken) {
          return res.status(409).json({ error: 'Username is already taken' });
        }
        user.username = normalizedUsername;
      }
    }

    if (displayName !== undefined) {
      const name = String(displayName).trim();
      if (name.length > 64) {
        return res.status(400).json({ error: 'Name cannot exceed 64 characters' });
      }
      user.displayName = name;
    }

    if (bio !== undefined) {
      const cleanBio = String(bio).trim();
      if (cleanBio.length > 200) {
        return res.status(400).json({ error: 'Bio cannot exceed 200 characters' });
      }
      user.bio = cleanBio;
    }

    if (avatarUrl !== undefined) {
      const photo = String(avatarUrl).trim();
      // Photos travel as base64 data URLs inside JSON — cap the payload so a
      // malicious/garbage request cannot blow up the request body.
      if (photo.length > 2 * 1024 * 1024) {
        return res.status(400).json({ error: 'Profile photo is too large (max ~1.5 MB)' });
      }
      user.avatarUrl = photo;
    }

    if (profileColor !== undefined) {
      const color = String(profileColor).trim();
      if (color && !PROFILE_COLOR_KEYS.includes(color)) {
        return res.status(400).json({ error: 'Invalid profile color' });
      }
      user.profileColor = color;
    }

    if (emojiStatus !== undefined) {
      const emoji = String(emojiStatus).trim();
      if ([...emoji].length > 4) {
        return res.status(400).json({ error: 'Emoji status is too long' });
      }
      user.emojiStatus = emoji;
    }

    if (phoneNumber !== undefined) {
      const phone = String(phoneNumber).trim();
      // Keep only characters a phone number can contain.
      if (!/^[+()\-\s\d]{0,24}$/.test(phone)) {
        return res.status(400).json({ error: 'Please enter a valid phone number' });
      }
      user.phoneNumber = phone;
    }

    if (birthday !== undefined) {
      const value = String(birthday).trim();
      if (value && !isValidBirthday(value)) {
        return res.status(400).json({
          error: 'Birthday must be in YYYY-MM-DD or MM-DD format',
        });
      }
      user.birthday = value;
    }

    if (savedMusic !== undefined) {
      if (!Array.isArray(savedMusic)) {
        return res.status(400).json({ error: 'savedMusic must be a list' });
      }
      if (savedMusic.length > 30) {
        return res.status(400).json({ error: 'You can save up to 30 tracks' });
      }
      const tracks = [];
      for (const item of savedMusic) {
        let url = String(item?.url || '').trim();
        // An attached file arrives inline and is stored as a media URL.
        if (url.startsWith('data:')) {
          if (!url.startsWith('data:audio/')) {
            return res.status(400).json({ error: 'Saved music must be an audio file' });
          }
          try {
            const saved = await mediaService.ingestToGridFs(url, { req, filename: 'track' });
            url = saved ? saved.url : '';
          } catch (err) {
            if (err && err.code === 'MEDIA_TOO_LARGE') {
              return res.status(413).json({ error: 'That audio file is too large.' });
            }
            throw err;
          }
        }
        tracks.push({
          title: String(item?.title || '').trim().slice(0, 120),
          artist: String(item?.artist || '').trim().slice(0, 120),
          url: url.slice(0, 500),
        });
      }
      user.savedMusic = tracks.filter((item) => item.title || item.artist || item.url);
    }

    await user.save();

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      user: publicUser(user),
    });
  } catch (error) {
    console.error('[AuthController.updateProfile] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Update user PINs (requires authentication in SECRET mode for security)
 * PUT /api/auth/pins
 * Body: { currentSafePin, newBlogPin?, newSafePin? }
 * Both new PINs are optional, but any provided one must be exactly 4 digits,
 * and the Blog PIN and Safe PIN must stay different — the dual-PIN stealth
 * routing depends on them resolving to different modes.
 */
exports.updatePins = async (req, res) => {
  try {
    const { currentSafePin, newBlogPin, newSafePin } = req.body || {};

    if (!currentSafePin || !isValidPin(currentSafePin)) {
      return res.status(400).json({ error: 'Current Safe PIN must be exactly 4 digits' });
    }

    if (newBlogPin !== undefined && !isValidPin(newBlogPin)) {
      return res.status(400).json({ error: 'New Blog PIN must be exactly 4 digits' });
    }
    if (newSafePin !== undefined && !isValidPin(newSafePin)) {
      return res.status(400).json({ error: 'New Safe PIN must be exactly 4 digits' });
    }

    const user = await User.findById(req.user.userId).select('+safePinHash +blogPinHash');
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const isMatch = await user.compareSafePin(currentSafePin);
    if (!isMatch) {
      return res.status(401).json({ error: 'Current Safe PIN is incorrect' });
    }

    const nextBlogPin = newBlogPin !== undefined ? normalizePin(newBlogPin) : null;
    const nextSafePin = newSafePin !== undefined ? normalizePin(newSafePin) : null;

    // The two PINs must never collide — one opens the decoy blog, the other
    // the private chat. Keep whatever is not being changed in the comparison.
    if (nextBlogPin && nextSafePin && nextBlogPin === nextSafePin) {
      return res.status(400).json({
        error: 'Blog PIN and Safe PIN must be different for stealth routing to function',
      });
    }
    if (nextBlogPin && !nextSafePin && nextBlogPin === normalizePin(currentSafePin)) {
      return res.status(400).json({
        error: 'New Blog PIN must be different from your Safe PIN',
      });
    }
    if (nextSafePin && !nextBlogPin && nextSafePin === normalizePin(currentSafePin)) {
      return res.status(400).json({
        error: 'New Safe PIN must be different from your current Safe PIN',
      });
    }

    if (nextBlogPin) {
      user.blogPinHash = await User.hashPin(nextBlogPin);
      user.blogPinEnc = encryptPin(nextBlogPin);
    }
    if (nextSafePin) {
      user.safePinHash = await User.hashPin(nextSafePin);
      user.safePinEnc = encryptPin(nextSafePin);
    }

    user.pendingPinReset = null;
    await user.save();

    const changed = [];
    if (nextBlogPin) changed.push('Blog');
    if (nextSafePin) changed.push('Safe');

    res.status(200).json({
      success: true,
      message: changed.length
        ? `${changed.join(' & ')} PIN updated successfully`
        : 'No PIN changes requested',
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/** FCM registration tokens are long opaque strings; reject junk early. */
function normalizeFcmToken(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!token || token.length > 4096) return '';
  return token;
}

function deviceFields(body) {
  const source = body || {};
  return {
    deviceId: String(source.deviceId || '').trim().slice(0, 128),
    platform: String(source.platform || '').trim().slice(0, 40),
    deviceName: String(source.deviceName || '').trim().slice(0, 80),
  };
}

/**
 * Register / Update the FCM push token for THIS device.
 * POST /api/auth/fcm-token  { fcmToken, deviceId, deviceName, platform }
 *
 * A device (one FCM token) can only be signed in to one account at a time. The
 * token is therefore detached from every OTHER account here — otherwise a
 * phone that switches from account X to account Y keeps receiving X's message
 * and call pushes. Tokens are stored per DeviceSession so an account signed in
 * on several phones is pushed to all of them (Telegram-style multi-device).
 */
exports.updateFcmToken = async (req, res) => {
  try {
    const token = normalizeFcmToken(req.body && req.body.fcmToken);
    if (!token) {
      return res.status(400).json({ error: 'fcmToken is required' });
    }

    const userId = req.user.userId;
    const { deviceId, platform, deviceName } = deviceFields(req.body);
    const now = new Date();

    // 1. This physical device now belongs to the signed-in account only.
    const cleanup = [
      User.updateMany(
        { _id: { $ne: userId }, fcmToken: token },
        { $set: { fcmToken: null } }
      ),
      DeviceSession.updateMany(
        { userId: { $ne: userId }, fcmToken: token },
        { $set: { fcmToken: '' } }
      ),
    ];
    if (deviceId) {
      // Account switch on the same phone: end the previous account's session
      // row for this device so it also disappears from its Devices screen.
      cleanup.push(
        DeviceSession.deleteMany({ userId: { $ne: userId }, deviceId })
      );
    }
    try {
      await Promise.all(cleanup);
    } catch (err) {
      console.error('[AuthController.updateFcmToken] detach error:', err.message);
    }

    // 2. Bind the token to this account + device.
    if (deviceId) {
      // Drop the same token from stale rows of this account with another id.
      await DeviceSession.updateMany(
        { userId, deviceId: { $ne: deviceId }, fcmToken: token },
        { $set: { fcmToken: '' } }
      ).catch(() => {});

      let session = null;
      try {
        session = await DeviceSession.findOne({ userId, deviceId });
      } catch (_) {}

      if (session) {
        session.fcmToken = token;
        if (platform) session.platform = platform;
        if (deviceName) session.name = deviceName;
        session.lastSeenAt = now;
        session.revokedAt = null;
        await session.save().catch(() => {});
      } else {
        try {
          await DeviceSession.create({
            userId,
            deviceId,
            name: deviceName || 'Device',
            platform,
            fcmToken: token,
            lastSeenAt: now,
          });
        } catch (_) {
          // recordLogin may have created the same row concurrently.
          await DeviceSession.updateOne(
            { userId, deviceId },
            { $set: { fcmToken: token, lastSeenAt: now } }
          ).catch(() => {});
        }
      }
    }

    // 3. `User.fcmToken` belongs to legacy app builds that register a token
    // WITHOUT a deviceId. A device-aware client must not overwrite it,
    // otherwise an old app signed in on another phone loses its notifications
    // whenever this account signs in elsewhere. When the value happens to be
    // this same device's token, clear the duplicate instead.
    if (deviceId) {
      await User.updateOne(
        { _id: userId, fcmToken: token },
        { $set: { fcmToken: null } }
      ).catch(() => {});
    } else {
      await User.updateOne({ _id: userId }, { $set: { fcmToken: token } });
    }

    res.status(200).json({ success: true, message: 'FCM token registered' });
  } catch (error) {
    console.error('[AuthController.updateFcmToken] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Unregister this device's push token (sign-out / account switch).
 * DELETE /api/auth/fcm-token  { deviceId?, fcmToken? }
 *
 * The device must stop receiving pushes for the account it is leaving. This is
 * best-effort cleanup: even if it fails, the next account's token registration
 * detaches the token from this one.
 */
exports.clearFcmToken = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { deviceId } = deviceFields(req.body);
    const token = normalizeFcmToken(req.body && req.body.fcmToken);

    let clearedToken = token;
    if (deviceId) {
      let session = null;
      try {
        session = await DeviceSession.findOne({ userId, deviceId });
      } catch (_) {}
      if (session) {
        if (session.fcmToken) clearedToken = session.fcmToken;
        session.fcmToken = '';
        await session.save().catch(() => {});
      }
    }
    if (clearedToken) {
      await DeviceSession.updateMany(
        { userId, fcmToken: clearedToken },
        { $set: { fcmToken: '' } }
      ).catch(() => {});
      await User.updateOne(
        { _id: userId, fcmToken: clearedToken },
        { $set: { fcmToken: null } }
      ).catch(() => {});
    }

    res.status(200).json({ success: true, message: 'FCM token cleared' });
  } catch (error) {
    console.error('[AuthController.clearFcmToken] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * The email a Google ID token proves, or null. Stricter than sign-in: the
 * token must be issued for this app and the address verified, because the
 * result is allowed to replace the account's PINs.
 */
async function verifiedGoogleEmail(idToken) {
  if (!idToken || !GOOGLE_CLIENT_ID) return null;
  let claims = null;
  const client = getGoogleClient();
  if (client) {
    try {
      const ticket = await client.verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID });
      claims = ticket.getPayload();
    } catch (_) {}
  }
  if (!claims) {
    try {
      const response = await fetchWithTimeout(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
      );
      if (response.ok) claims = await response.json();
    } catch (_) {}
  }
  if (!claims || claims.aud !== GOOGLE_CLIENT_ID) return null;
  if (String(claims.email_verified) !== 'true') return null;
  return String(claims.email || '').trim().toLowerCase() || null;
}

/**
 * Forgot PIN: prove the account's Google address, choose new PINs, then wait.
 * The old PINs keep working meanwhile, and using one cancels the request, so a
 * borrowed phone with a signed-in Google account cannot take over silently.
 * POST /api/auth/recover  { idToken, blogPin, safePin }
 */
exports.requestPinReset = async (req, res) => {
  try {
    const { idToken, blogPin, safePin } = req.body || {};
    if (!isValidPin(blogPin) || !isValidPin(safePin)) {
      return res.status(400).json({ error: 'Both PINs must be exactly 4 digits' });
    }
    if (normalizePin(blogPin) === normalizePin(safePin)) {
      return res.status(400).json({ error: 'Blog PIN and Safe PIN must be different' });
    }
    const email = await verifiedGoogleEmail(idToken);
    if (!email) {
      return res.status(401).json({
        code: 'GOOGLE_VERIFICATION_FAILED',
        error: 'Google could not verify this account.',
      });
    }
    const user = await User.findOne({ email, isBot: { $ne: true } }).select('_id');
    if (!user) {
      return res.status(404).json({ error: 'No Safe Blog account uses this Google address.' });
    }

    const effectiveAt = new Date(Date.now() + PIN_RESET_DELAY_HOURS * 3600 * 1000);
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          pendingPinReset: {
            blogPinHash: await User.hashPin(normalizePin(blogPin)),
            safePinHash: await User.hashPin(normalizePin(safePin)),
            blogPinEnc: encryptPin(normalizePin(blogPin)),
            safePinEnc: encryptPin(normalizePin(safePin)),
            effectiveAt,
          },
        },
      }
    );
    botService
      .sendBotNotice(
        user._id,
        `🔑 A PIN reset was requested with your Google account.\n\nThe new PINs start working in ${PIN_RESET_DELAY_HOURS} hours.\n\nIf this wasn't you, lock the app and sign in with your current PIN to cancel it.`,
        { preview: '🔑 PIN reset requested', fcmTitle: 'Safe Blog' }
      )
      .catch(() => {});

    res.status(200).json({ success: true, effectiveAt, waitHours: PIN_RESET_DELAY_HOURS });
  } catch (error) {
    console.error('[AuthController.requestPinReset] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Permanently delete the signed-in account and all data it owns.
 * Requires the current Safe PIN as explicit confirmation. Used by
 * Settings → Privacy and Security → Delete my account (Google Play data
 * deletion requirement).
 */
exports.deleteAccount = async (req, res) => {
  try {
    const { currentSafePin } = req.body || {};
    if (!isValidPin(currentSafePin)) {
      return res.status(400).json({ error: 'Current Safe PIN must be exactly 4 digits' });
    }

    const user = await User.findById(req.user.userId).select('+safePinHash');
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const isMatch = await user.compareSafePin(normalizePin(currentSafePin));
    if (!isMatch) {
      return res.status(401).json({ error: 'Current Safe PIN is incorrect' });
    }

    await accountDeletionService.deleteAccount(req.user.userId);
    return res.status(200).json({
      success: true,
      message: 'Account permanently deleted',
    });
  } catch (error) {
    console.error('[AuthController.deleteAccount] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};
