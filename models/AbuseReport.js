/**
 * Abuse / content reports submitted from the app (Google Play UGC policy:
 * users must be able to flag offensive content or abusive users).
 *
 * Kept in MongoDB so reports survive across backend nodes. Only metadata and
 * the reporter's free-text description are stored; the content itself stays
 * in place for moderators to review.
 */
const mongoose = require('mongoose');

const AbuseReportSchema = new mongoose.Schema(
  {
    reporter: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    reportedUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    reportedUsername: {
      type: String,
      default: '',
      maxlength: 64,
    },
    contentType: {
      type: String,
      enum: ['user', 'message', 'chat', 'blog', 'comment', 'status', 'other'],
      default: 'other',
    },
    contentId: {
      type: String,
      default: '',
      maxlength: 128,
    },
    details: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    status: {
      type: String,
      enum: ['open', 'reviewed', 'dismissed'],
      default: 'open',
      index: true,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.models.AbuseReport || mongoose.model('AbuseReport', AbuseReportSchema);
