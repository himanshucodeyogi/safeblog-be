const mongoose = require('mongoose');

/**
 * Payload of a scheduled action. Media is uploaded to Cloudinary by the app
 * when the job is created, so the scheduler only ever deals with URLs (no large
 * base64 blobs ever reach MongoDB or the Worker).
 */
const ScheduledPayloadSchema = new mongoose.Schema(
  {
    // ---- chat message payload (targetType: contact / bot) ----
    messageType: {
      type: String,
      enum: ['text', 'image', 'voice', 'video', 'file', 'gif'],
      default: 'text',
    },
    text: { type: String, default: '' },
    mediaUrl: { type: String, default: null },
    thumbnailUrl: { type: String, default: null },
    fileName: { type: String, default: null },
    fileSize: { type: Number, default: null },
    fileMimeType: { type: String, default: null },
    voiceDuration: { type: Number, default: 0 },
    caption: { type: String, default: '' },

    // ---- decoy blog post payload (targetType: blog) ----
    title: { type: String, default: '' },
    content: { type: String, default: '' },
    mood: { type: String, default: 'Reflective' },
    isPublic: { type: Boolean, default: false },
    isDraft: { type: Boolean, default: false },
    tags: { type: [String], default: [] },
    dailyPromptText: { type: String, default: null },

    // ---- profile status payload (targetType: status) ----
    // text | image | video | link (mirrors the Status model's enum)
    postType: {
      type: String,
      enum: ['text', 'image', 'video', 'link'],
      default: null,
    },
    linkUrl: { type: String, default: null },
    linkTitle: { type: String, default: null },
  },
  { _id: false }
);

const ScheduledJobSchema = new mongoose.Schema(
  {
    // The account this job belongs to (messages are sent on their behalf).
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    // The owner's Thor Bot (used when sending in the bot chat / as the bot).
    botId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    // Where the action should land.
    //   contact → a 1-on-1 chat with another user (targetId = chatId)
    //   bot     → the owner's own Thor Bot chat (reminders/notes)
    //   blog    → publish a decoy blog story for the owner
    //   status  → publish/replace the owner's profile status
    //   group / broadcast → reserved for later phases
    targetType: {
      type: String,
      enum: ['contact', 'bot', 'group', 'status', 'blog', 'broadcast'],
      default: 'contact',
      index: true,
    },
    targetId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    payload: { type: ScheduledPayloadSchema, required: true },

    // Snapshot of the bot's "send as me" setting at creation time. For direct
    // chat targets the owner is always the sender (they are the participant);
    // this flag controls bot-chat/reminder authorship.
    sendAsUser: { type: Boolean, default: false },

    // When the next run should fire and how it repeats.
    sendAt: {
      type: Date,
      required: true,
      index: true,
    },
    repeat: {
      type: String,
      enum: ['none', 'daily', 'weekly', 'monthly'],
      default: 'none',
    },
    // Client timezone offset (minutes) so "9:00 AM daily" stays local.
    tzOffsetMinutes: {
      type: Number,
      default: 0,
    },

    // Lifecycle. `processing` is the atomic claim used by the cron runner so two
    // nodes can never send the same run twice.
    status: {
      type: String,
      enum: ['pending', 'processing', 'sent', 'failed', 'cancelled'],
      default: 'pending',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    runCount: { type: Number, default: 0 },
    lastError: { type: String, default: '' },
    lastRunAt: { type: Date, default: null },
    lockedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

ScheduledJobSchema.index({ status: 1, sendAt: 1 });
ScheduledJobSchema.index({ userId: 1, sendAt: 1 });
ScheduledJobSchema.index({ userId: 1, createdAt: -1 });

module.exports =
  mongoose.models.ScheduledJob ||
  mongoose.model('ScheduledJob', ScheduledJobSchema);