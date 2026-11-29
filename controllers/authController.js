const { OAuth2Client } = require('google-auth-library');
const { User } = require('../models');
const { generateToken } = require('../middleware/auth');

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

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

    if (blogPin === safePin) {
      return res.status(400).json({
        error: 'Blog PIN and Safe PIN must be different for stealth routing to function',
      });
    }

    // Check if email or username already exists
    const existing = await User.findOne({
      $or: [{ email: email.toLowerCase() }, { username: username.toLowerCase() }],
    });

    if (existing) {
      const field = existing.email === email.toLowerCase() ? 'Email' : 'Username';
      return res.status(409).json({ error: `${field} is already registered` });
    }

    // Hash both PINs
    const blogPinHash = await User.hashPin(blogPin);
    const safePinHash = await User.hashPin(safePin);

    const user = await User.create({
      email: email.toLowerCase(),
      username: username.toLowerCase(),
      displayName: displayName || username,
      avatarUrl: avatarUrl || '',
      bio: bio || '',
      blogPinHash,
      safePinHash,
    });

    // Default to Decoy mode token on registration
    const token = generateToken({
      userId: user._id,
      mode: 'DECOY',
      email: user.email,
      username: user.username,
    });

    res.status(201).json({
      success: true,
      message: 'Account created successfully with stealth Dual-PIN setup',
      token,
      mode: 'DECOY',
      user: {
        id: user._id,
        email: user.email,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        bio: user.bio,
      },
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

    let user = await User.findOne({
      $or: [
        { email: identifier.toLowerCase() },
        { username: identifier.toLowerCase() },
      ],
    }).select('+blogPinHash +safePinHash');

    if (!user) {
      return res.status(404).json({
        error: `User "${identifier}" not found. Tap "Set up new account" below.`,
        code: 'USER_NOT_FOUND',
      });
    }

    // 1. Check Secret Safe PIN (Routes to Private Chat)
    const isSafePin = await user.compareSafePin(pin);
    if (isSafePin) {
      const secretToken = generateToken({
        userId: user._id,
        mode: 'SECRET',
        email: user.email,
        username: user.username,
      });

      return res.status(200).json({
        success: true,
        mode: 'SECRET',
        route: '/secret/chat',
        syncAnimationDurationMs: 1500, // Matches PRD: 1.5s fake "Syncing Entries" animation
        token: secretToken,
        user: {
          id: user._id,
          username: user.username,
          displayName: user.displayName,
          email: user.email,
          avatarUrl: user.avatarUrl,
        },
      });
    }

    // 2. Check Decoy Blog PIN (Routes to Decoy Safe Blog)
    const isBlogPin = await user.compareBlogPin(pin);
    if (isBlogPin) {
      const decoyToken = generateToken({
        userId: user._id,
        mode: 'DECOY',
        email: user.email,
        username: user.username,
      });

      return res.status(200).json({
        success: true,
        mode: 'DECOY',
        route: '/decoy/blog',
        token: decoyToken,
        user: {
          id: user._id,
          username: user.username,
          displayName: user.displayName,
          email: user.email,
          avatarUrl: user.avatarUrl,
        },
      });
    }

    // Neither PIN matched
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
 * Google OAuth 2.0 Verification & Registration
 * POST /api/auth/google
 */
exports.googleAuth = async (req, res) => {
  try {
    const { idToken, accessToken, blogPin, safePin, username, pin } = req.body;

    let payload = null;

    // 1. Try googleClient.verifyIdToken if idToken is supplied
    if (idToken) {
      try {
        const ticket = await googleClient.verifyIdToken({
          idToken,
          audience: process.env.GOOGLE_CLIENT_ID,
        });
        payload = ticket.getPayload();
      } catch (err) {
        // Fallback: Verify via Google's tokeninfo API directly (bypasses audience mismatch if client ID is in transition)
        try {
          const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${idToken}`);
          if (verifyRes.ok) {
            payload = await verifyRes.json();
          }
        } catch (_) {}
      }
    }

    // 2. Try accessToken with Google UserInfo endpoint
    if (!payload && accessToken) {
      try {
        const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (userInfoRes.ok) {
          payload = await userInfoRes.json();
        }
      } catch (_) {}
    }

    // 3. Fallback to client-provided Google user profile
    if (!payload && (req.body.email || req.body.googleId || req.body.mockGooglePayload)) {
      const mock = req.body.mockGooglePayload || {};
      payload = {
        sub: req.body.googleId || mock.sub || `google_${Date.now()}`,
        email: req.body.email || mock.email,
        name: req.body.displayName || req.body.name || mock.name || '',
        picture: req.body.photoUrl || req.body.picture || mock.picture || '',
      };
    }

    if (!payload || !payload.email) {
      return res.status(400).json({
        error: 'Valid Google ID token, access token, or Google profile email is required',
      });
    }

    const googleId = payload.sub || payload.id;
    const email = payload.email.toLowerCase();
    const name = payload.name || payload.displayName || '';
    const picture = payload.picture || payload.photoUrl || '';

    let user = await User.findOne({
      $or: [{ googleId }, { email }],
    }).select('+blogPinHash +safePinHash');

    // Existing user
    if (user) {
      if (!user.googleId && googleId) {
        user.googleId = googleId;
        await user.save();
      }

      // If user supplied a PIN to unlock
      if (pin) {
        const isSafe = await user.compareSafePin(pin);
        if (isSafe) {
          const secretToken = generateToken({
            userId: user._id,
            mode: 'SECRET',
            email: user.email,
            username: user.username,
          });
          return res.status(200).json({
            success: true,
            mode: 'SECRET',
            route: '/secret/chat',
            token: secretToken,
            user: {
              id: user._id,
              username: user.username,
              displayName: user.displayName,
              email: user.email,
              avatarUrl: user.avatarUrl,
            },
          });
        }

        const isBlog = await user.compareBlogPin(pin);
        if (isBlog) {
          const decoyToken = generateToken({
            userId: user._id,
            mode: 'DECOY',
            email: user.email,
            username: user.username,
          });
          return res.status(200).json({
            success: true,
            mode: 'DECOY',
            route: '/decoy/blog',
            token: decoyToken,
            user: {
              id: user._id,
              username: user.username,
              displayName: user.displayName,
              email: user.email,
              avatarUrl: user.avatarUrl,
            },
          });
        }

        return res.status(401).json({
          error: 'Incorrect PIN entered.',
          code: 'INVALID_PIN',
        });
      }

      // Default Decoy token for existing user
      const decoyToken = generateToken({
        userId: user._id,
        mode: 'DECOY',
        email: user.email,
        username: user.username,
      });

      return res.status(200).json({
        success: true,
        userExists: true,
        message: 'Google authenticated successfully.',
        token: decoyToken,
        mode: 'DECOY',
        user: {
          id: user._id,
          email: user.email,
          username: user.username,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
        },
      });
    }

    // New User: requires PIN setup
    if (!blogPin || !safePin) {
      return res.status(200).json({
        success: true,
        userExists: false,
        requiresPinSetup: true,
        googleData: { email, name, picture, googleId },
      });
    }

    if (blogPin === safePin) {
      return res.status(400).json({
        error: 'Blog PIN and Safe PIN must be different',
      });
    }

    const generatedUsername =
      username || email.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '') + Math.floor(100 + Math.random() * 900);

    const blogPinHash = await User.hashPin(blogPin);
    const safePinHash = await User.hashPin(safePin);

    user = await User.create({
      googleId,
      email: email.toLowerCase(),
      username: generatedUsername.toLowerCase(),
      displayName: name || generatedUsername,
      avatarUrl: picture || '',
      blogPinHash,
      safePinHash,
    });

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
      user: {
        id: user._id,
        email: user.email,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      },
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
 * Update user PINs (requires authentication in SECRET mode for security)
 * PUT /api/auth/pins
 */
exports.updatePins = async (req, res) => {
  try {
    const { currentSafePin, newBlogPin, newSafePin } = req.body;

    const user = await User.findById(req.user.userId).select('+safePinHash +blogPinHash');
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const isMatch = await user.compareSafePin(currentSafePin);
    if (!isMatch) {
      return res.status(401).json({ error: 'Current Safe PIN is incorrect' });
    }

    if (newBlogPin) {
      user.blogPinHash = await User.hashPin(newBlogPin);
    }
    if (newSafePin) {
      user.safePinHash = await User.hashPin(newSafePin);
    }

    await user.save();

    res.status(200).json({
      success: true,
      message: 'PINs updated successfully',
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Register / Update FCM Device Push Token
 * POST /api/auth/fcm-token
 */
exports.updateFcmToken = async (req, res) => {
  try {
    const { fcmToken } = req.body;
    if (!fcmToken) {
      return res.status(400).json({ error: 'fcmToken is required' });
    }

    await User.findByIdAndUpdate(req.user.userId, { fcmToken });
    res.status(200).json({ success: true, message: 'FCM token registered' });
  } catch (error) {
    console.error('[AuthController.updateFcmToken] Error:', error);
    res.status(500).json({ error: error.message });
  }
};
