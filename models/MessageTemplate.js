const mongoose = require('mongoose');

/**
 * A reusable message snippet ("quick reply" / template) owned by one account.
 *
 * Templates are composed into scheduled messages, broadcasts and normal chat
 * input from the app. They are plain text so they can be sent on any channel.
 */
const MessageTemplateSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      trim: true,
      required: true,
      maxlength: [80, 'Template title is too long'],
    },
    body: {
      type: String,
      trim: true,
      required: true,
      maxlength: [2000, 'Template body is too long'],
    },
  },
  { timestamps: true }
);

MessageTemplateSchema.index({ userId: 1, updatedAt: -1 });

module.exports =
  mongoose.models.MessageTemplate ||
  mongoose.model('MessageTemplate', MessageTemplateSchema);