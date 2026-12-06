const mongoose = require('mongoose');

/**
 * One current profile status per user (Telegram / WhatsApp style).
 *
 * The status is shown on the owner's profile inside the private chat app and
 * can be a text note, an uploaded photo, an uploaded short video, or a link to
 * a video (for example a YouTube URL). Replacing a status overwrites the
 * previous one, so a user always has at most one active status.
 *
 * Media is stored inline as a base64 data URI, matching how chat attachments
 * already travel. The controller enforces size caps so a status document stays
 * below MongoDB's 16 MB per-document limit.
 */
const StatusSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Status owner is required'],
      unique: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['text', 'image', 'video', 'link'],
      required: [true, 'Status type is required'],
    },
    // Caption for media/link statuses, or the full body of a text status.
    text: {
      type: String,
      trim: true,
      maxlength: [500, 'Status text cannot exceed 500 characters'],
      default: '',
    },
    // data:image/...;base64,... or data:video/...;base64,... (or an https URL).
    mediaUrl: {
      type: String,
      default: '',
    },
    mediaMimeType: {
      type: String,
      default: '',
    },
    fileName: {
      type: String,
      default: '',
    },
    // Raw (pre-base64) size in bytes, used for display only.
    fileSize: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Unique viewers of this status. Reset whenever the status is replaced.
    viewCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    linkUrl: {
      type: String,
      default: '',
      maxlength: [2048, 'Status link is too long'],
    },
    linkTitle: {
      type: String,
      default: '',
      maxlength: [200, 'Link title cannot exceed 200 characters'],
    },
    // Optional preview image for the link card (YouTube thumbnails are derived
    // automatically by the controller).
    linkThumbnailUrl: {
      type: String,
      default: '',
      maxlength: [2048, 'Link thumbnail URL is too long'],
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

StatusSchema.index({ updatedAt: -1 });

module.exports = mongoose.models.Status || mongoose.model('Status', StatusSchema);
