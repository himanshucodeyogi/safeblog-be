const mongoose = require('mongoose');

/**
 * One row per person who opened a status. The unique (status, viewer) index
 * makes repeated opens idempotent so the owner's view count never inflates.
 *
 * Views are stored separately from the Status document because a status can
 * carry multi-megabyte media and because the owner needs a chronological
 * viewer list. Rows are deleted when the status is replaced or removed.
 */
const StatusViewSchema = new mongoose.Schema(
  {
    status: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Status',
      required: true,
      index: true,
    },
    viewer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    viewedAt: {
      type: Date,
      default: Date.now,
    },
    // Mirrors the parent status expiry so viewer rows are cleaned up too.
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  },
  { timestamps: true }
);

StatusViewSchema.index({ status: 1, viewer: 1 }, { unique: true });
StatusViewSchema.index({ status: 1, viewedAt: -1 });
StatusViewSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports =
  mongoose.models.StatusView ||
  mongoose.model('StatusView', StatusViewSchema);
