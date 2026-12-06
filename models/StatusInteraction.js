const mongoose = require('mongoose');

/**
 * A reaction or comment left on a status. The matching chat message lives in
 * the private conversation (Message.statusId), so the owner can tap it and
 * reopen the exact status. This row powers the viewers sheet, which shows
 * people who interacted first.
 */
const StatusInteractionSchema = new mongoose.Schema(
  {
    status: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Status',
      required: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['reaction', 'comment'],
      required: true,
    },
    emoji: {
      type: String,
      default: '',
      maxlength: 10,
    },
    comment: {
      type: String,
      default: '',
      maxlength: 500,
    },
    // The chat message that delivered this interaction.
    message: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    // Mirrors the parent status expiry so interaction rows are cleaned up too.
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  },
  { timestamps: true }
);

StatusInteractionSchema.index({ status: 1, createdAt: -1 });
StatusInteractionSchema.index({ status: 1, user: 1, createdAt: -1 });
StatusInteractionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports =
  mongoose.models.StatusInteraction ||
  mongoose.model('StatusInteraction', StatusInteractionSchema);
