/**
 * Abuse / content reporting (Google Play UGC policy).
 *
 * POST /api/reports   { contentType, contentId?, reportedUserId?,
 *                       reportedUsername?, details }
 *
 * Any signed-in user can flag a user, message, chat, blog entry, comment or
 * status. Reports are stored for moderator review.
 */
const mongoose = require('mongoose');
const { User, AbuseReport } = require('../models');

const ALLOWED_TYPES = new Set([
  'user',
  'message',
  'chat',
  'blog',
  'comment',
  'status',
  'other',
]);

// Soft rate limit: max 20 reports per account per hour.
const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

exports.createReport = async (req, res) => {
  try {
    const reporterId = req.user && req.user.userId;
    if (!reporterId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const body = req.body || {};
    const details = String(body.details || '').trim();
    if (details.length < 5) {
      return res
        .status(400)
        .json({ error: 'Please describe the problem in at least 5 characters' });
    }
    if (details.length > 2000) {
      return res.status(400).json({ error: 'Report details are too long (max 2000 characters)' });
    }

    const rawType = String(body.contentType || 'other').trim().toLowerCase();
    const contentType = ALLOWED_TYPES.has(rawType) ? rawType : 'other';
    const contentId = String(body.contentId || '').trim().slice(0, 128);

    let reportedUsername = String(body.reportedUsername || '').trim().slice(0, 64);
    let reportedUser = null;

    const rawUserId = String(body.reportedUserId || '').trim();
    if (rawUserId && mongoose.Types.ObjectId.isValid(rawUserId)) {
      reportedUser = rawUserId;
    } else if (reportedUsername) {
      const target = await User.findOne({ username: reportedUsername })
        .select('_id username')
        .lean();
      if (target) {
        reportedUser = String(target._id);
        reportedUsername = target.username || reportedUsername;
      }
    }

    // Do not let a user drown moderators in duplicate/spam reports.
    const since = new Date(Date.now() - RATE_LIMIT_WINDOW_MS);
    const recent = await AbuseReport.countDocuments({
      reporter: reporterId,
      createdAt: { $gte: since },
    });
    if (recent >= RATE_LIMIT_MAX) {
      return res
        .status(429)
        .json({ error: 'Too many reports. Please try again later.' });
    }

    const report = await AbuseReport.create({
      reporter: reporterId,
      reportedUser: reportedUser || null,
      reportedUsername,
      contentType,
      contentId,
      details,
    });

    return res.status(201).json({
      success: true,
      reportId: String(report._id),
      message: 'Report submitted. Our team will review it.',
    });
  } catch (error) {
    console.error('[ReportController.createReport] Error:', error);
    return res.status(500).json({ error: 'Could not submit report. Please try again.' });
  }
};
