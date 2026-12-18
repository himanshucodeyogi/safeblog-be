const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { authenticateToken, requireMode } = require('../middleware/auth');

// Public Auth Endpoints
router.post('/register', authController.register);
router.post('/verify-pin', authController.verifyPin);
router.post('/google', authController.googleAuth);
router.post('/recover', authController.requestPinReset);
router.get('/google-debug', authController.googleDebug);

// Authenticated Endpoints
router.get('/me', authenticateToken, authController.getMe);
router.post('/fcm-token', authenticateToken, authController.updateFcmToken);
router.delete('/fcm-token', authenticateToken, authController.clearFcmToken);
router.put('/pins', authenticateToken, requireMode('SECRET'), authController.updatePins);
router.delete('/account', authenticateToken, requireMode('SECRET'), authController.deleteAccount);

// Telegram-style profile customization (own profile: name, bio, photo, color, emoji status)
router.put('/profile', authenticateToken, authController.updateProfile);

module.exports = router;
