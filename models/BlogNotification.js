const mongoose = require('mongoose');

const BlogNotificationSchema = new mongoose.Schema(
  {
    // Recipient of the notification.
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    // Person who performed the action (like / comment / follow).
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    type: {
      type: String,
      enum: ['like', 'comment', 'follow', 'new_post'],
      required: true,
    },
    blogId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DecoyBlog',
      default: null,
    },
    commentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BlogComment',
      default: null,
    },
    commentText: {
      type: String,
      trim: true,
      maxlength: [300, 'Notification snippet is too long'],
      default: '',
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  { timestamps: true }
);

BlogNotificationSchema.index({ userId: 1, createdAt: -1 });
BlogNotificationSchema.index({ userId: 1, isRead: 1 });

module.exports =
  mongoose.models.BlogNotification ||
  mongoose.model('BlogNotification', BlogNotificationSchema);
