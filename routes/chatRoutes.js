const express = require('express');
const router = express.Router();
const chatController = require('../controllers/chatController');
const statusController = require('../controllers/statusController');
const { authenticateToken, requireMode } = require('../middleware/auth');

// All chat routes require authentication
router.use(authenticateToken);

// Ghost Notification Background Polling (Allows both DECOY and SECRET mode tokens
// so stealth prompts can trigger even when the user is browsing the decoy blog)
router.get('/poll', chatController.pollGhostNotifications);

// Presence heartbeat & immediate offline signal (keeps "Active now" real-time)
router.patch('/presence/heartbeat', chatController.heartbeatPresence);
router.post('/presence/offline', chatController.offlinePresence);
router.patch('/presence/offline', chatController.offlinePresence);

// Secret interface enforcement for private messages and conversation contents
router.use(requireMode('SECRET'));

// SSE Real-Time Stream (Supports ?token= in query string or Bearer token)
router.get('/stream', chatController.streamChatSSE);

// User Discovery in Secret App
router.get('/users/search', chatController.searchUsers);

// Profile status (text / photo / video / video link)
router.get('/status/me', statusController.getMyStatus);
router.put('/status/me', statusController.upsertMyStatus);
router.delete('/status/me', statusController.deleteMyStatus);
router.get('/status/feed', statusController.getStatusFeed);
router.get('/status/user/:userId', statusController.getUserStatus);
router.get('/status/id/:statusId', statusController.getStatusById);
router.post('/status/:statusId/view', statusController.recordStatusView);
router.get('/status/:statusId/viewers', statusController.getStatusViewers);

// Real GIF search (Giphy/Tenor proxy; see services/gifService.js)
router.get('/gifs', chatController.getGifs);

// Conversations & unified delta sync
router.get('/sync', chatController.syncDelta);
router.get('/conversations', chatController.getConversations);
router.post('/conversations', chatController.getOrCreateConversation);

// Typing indicator signal (real-time "typing..." for the other participant)
router.post('/conversations/:chatId/typing', chatController.signalTyping);
router.delete('/conversations/:chatId', chatController.deleteConversation);
router.delete('/conversations/:chatId/messages', chatController.clearChatHistory);
router.patch('/conversations/:chatId/mute', chatController.toggleMute);
router.patch('/conversations/:chatId/archive', chatController.toggleArchive);
router.patch('/conversations/:chatId/pin', chatController.togglePinChat);
router.patch('/conversations/:chatId/pin-message', chatController.togglePinMessage);
router.patch('/conversations/:chatId/timer', chatController.setSelfDestructTimer);
// Telegram-style LOCAL contact customization (custom name / emoji / color per chat)
router.put('/conversations/:chatId/contact-profile', chatController.updateContactProfile);
router.get('/conversations/:chatId/messages', chatController.getMessages);

// Messages
router.post('/messages', chatController.sendMessage);
router.delete('/messages/:messageId', chatController.deleteMessage);
router.put('/messages/:messageId', chatController.editMessage);
router.patch('/messages/read', chatController.markAsRead);
router.post('/messages/:messageId/react', chatController.addReaction);

module.exports = router;
