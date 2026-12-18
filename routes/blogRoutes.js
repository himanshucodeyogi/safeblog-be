const express = require('express');
const router = express.Router();
const blogController = require('../controllers/blogController');
const { authenticateToken, optionalAuth } = require('../middleware/auth');

// Public or optionally authenticated routes
router.get('/today', optionalAuth, blogController.getTodayData);
router.get('/explore', optionalAuth, blogController.getExploreFeed);
router.get('/profile', optionalAuth, blogController.getUserProfile);
router.get(
  '/profile/connections',
  optionalAuth,
  blogController.getConnections
);
router.get('/calendar/review', authenticateToken, blogController.getCalendarData);

// Notifications must come before /:id so "notifications" is not treated as an id.
router.get('/notifications', authenticateToken, blogController.getNotifications);
router.patch(
  '/notifications/read',
  authenticateToken,
  blogController.markNotificationsRead
);

// Full JSON export of the authenticated user's journal (before /:id).
router.get('/export', authenticateToken, blogController.exportBlogs);

// Comments (read is public for public stories, writes require auth)
router.get('/:id/comments', optionalAuth, blogController.getComments);

// Specific ID route (must come after specific path routes)
router.get('/:id', optionalAuth, blogController.getEntryById);

// Authenticated Decoy Blog mutating routes
router.use(authenticateToken);

router.post('/', blogController.createEntry);
router.put('/:id', blogController.updateEntry);
router.delete('/:id', blogController.deleteEntry);
router.post('/:id/like', blogController.toggleLike);
router.post('/:id/bookmark', blogController.toggleBookmark);
router.post('/:id/comments', blogController.addComment);
router.delete('/:id/comments/:commentId', blogController.deleteComment);
router.post('/authors/:id/follow', blogController.toggleFollow);

module.exports = router;
