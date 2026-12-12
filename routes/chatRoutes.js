const express = require('express');
const router = express.Router();
const chatController = require('../controllers/chatController');
const statusController = require('../controllers/statusController');
const botController = require('../controllers/botController');
const jobController = require('../controllers/jobController');
const templateController = require('../controllers/templateController');
const autoReplyController = require('../controllers/autoReplyController');
const broadcastController = require('../controllers/broadcastController');
const groupController = require('../controllers/groupController');
const aiController = require('../controllers/aiController');
const privacyController = require('../controllers/privacyController');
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

// Thor Bot — per-account assistant profile & settings
router.get('/bot', botController.getBot);
router.patch('/bot', botController.updateBot);

// Scheduled actions (messages / reminders)
router.post('/jobs', jobController.createJob);
router.get('/jobs', jobController.listJobs);
router.get('/jobs/:id', jobController.getJob);
router.patch('/jobs/:id', jobController.updateJob);
router.delete('/jobs/:id', jobController.cancelJob);
router.post('/jobs/:id/run-now', jobController.runJobNow);

// Quick-reply templates
router.get('/templates', templateController.listTemplates);
router.post('/templates', templateController.createTemplate);
router.patch('/templates/:id', templateController.updateTemplate);
router.delete('/templates/:id', templateController.deleteTemplate);

// Away auto-reply settings
router.get('/autoreply', autoReplyController.getAutoReply);
router.patch('/autoreply', autoReplyController.updateAutoReply);

// Broadcast one message to many contacts
router.post('/broadcast', broadcastController.broadcast);

// Thor Bot AI features (NVIDIA NIM). All are read/compose helpers — nothing is
// sent without an explicit follow-up action from the client.
router.get('/ai/status', aiController.getStatus);
router.post('/ai/smart-replies', aiController.smartReplies);
router.post('/ai/summarize', aiController.summarize);
router.post('/ai/translate', aiController.translate);
router.post('/ai/caption', aiController.caption);
router.post('/ai/command', aiController.command);

// Privacy & security: ghost mode, device sessions, panic wipe.
router.get('/privacy', privacyController.getPrivacy);
router.patch('/privacy', privacyController.updatePrivacy);
router.put('/two-step', privacyController.setTwoStep);
router.get('/devices', privacyController.listDevices);
router.delete('/devices/:id', privacyController.revokeDevice);
router.post('/devices/revoke-others', privacyController.revokeOthers);
router.post('/panic-wipe', privacyController.panicWipe);

// Group chats (public + private). Join is invite-code only — no discovery.
router.post('/groups', groupController.createGroup);
router.get('/groups', groupController.listGroups);
router.post('/groups/join', groupController.joinGroup);
router.get('/groups/:groupId', groupController.getGroup);
router.patch('/groups/:groupId', groupController.updateGroup);
router.delete('/groups/:groupId', groupController.deleteGroup);
router.post('/groups/:groupId/members', groupController.addMembers);
router.delete('/groups/:groupId/members/:memberId', groupController.removeMember);
router.post('/groups/:groupId/admins', groupController.setAdmin);
router.post('/groups/:groupId/invite/rotate', groupController.rotateInvite);
router.post('/groups/:groupId/leave', groupController.leaveGroup);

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
router.post('/messages/:messageId/forward', chatController.forwardMessage);

// Voice / video calls (signalling + history; honours the "Calls" audience)
router.get('/calls', chatController.listCalls);
router.post('/calls', chatController.createCall);
// NOTE: the fixed GET paths below must stay above anything with /:callId.
router.get('/calls/ice', chatController.getCallIceServers);
router.get('/calls/pending', chatController.getPendingCalls);
router.get('/calls/signals', chatController.getCallSignals);
router.post('/calls/:callId/signal', chatController.postCallSignal);
router.patch('/calls/:callId', chatController.updateCallStatus);

// Profile gifts (honour the recipient's messaging audience)
router.post('/gifts', chatController.sendGift);

module.exports = router;
