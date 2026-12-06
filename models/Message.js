const mongoose = require('mongoose');

const MessageReactionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    emoji: {
      type: String,
      required: true,
      maxlength: 10,
    },
  },
  { _id: false }
);

const MessageSchema = new mongoose.Schema(
  {
    chatId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PrivateChat',
      required: [true, 'Chat ID is required'],
      index: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Sender ID is required'],
      index: true,
    },
    // The message text (can store plaintext or AES-256 client-side encrypted ciphertext)
    text: {
      type: String,
      default: '',
    },
    // Optional attached image (base64 data URI or image URL)
    imageUrl: {
      type: String,
      default: null,
    },
    // Optional attached document/file (base64 data URI, any file type)
    fileUrl: {
      type: String,
      default: null,
    },
    // GridFS object ids backing imageUrl / fileUrl once a large inline base64
    // attachment is offloaded to GridFS (see services/mediaService.js). Kept so
    // the bytes can be deleted when the message is deleted.
    imageMediaId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    fileMediaId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    // Original file name (e.g. "report.pdf") — shown in the chat bubble
    fileName: {
      type: String,
      default: null,
    },
    // File size in bytes (raw, before base64 encoding)
    fileSize: {
      type: Number,
      default: null,
    },
    // File MIME type (e.g. "application/pdf")
    fileMimeType: {
      type: String,
      default: null,
    },
    // Read status for Telegram-style single check (sent) vs double checks (read)
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    readAt: {
      type: Date,
      default: null,
    },
    // Quoted reply support (Matches the reply box preview in the UI screenshots)
    replyTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    // Message type: text, image, voice note, file/document, animated gif
    messageType: {
      type: String,
      enum: ['text', 'image', 'voice', 'file', 'system', 'gif'],
      default: 'text',
    },
    // Edit support: a message may be rewritten by its sender inside a short
    // window (1 minute) after it was sent — see chatController.editMessage.
    isEdited: {
      type: Boolean,
      default: false,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    // Voice note duration in seconds
    voiceDuration: {
      type: Number,
      default: 0,
    },
    // Message pinning support
    isPinned: {
      type: Boolean,
      default: false,
    },
    // Starred / Saved message support
    isStarred: {
      type: Boolean,
      default: false,
    },
    // Self-destruct expiration timestamp
    expiresAt: {
      type: Date,
      default: null,
      index: true,
    },
    // Client-generated idempotency key so multi-server failover retries never
    // create duplicate messages.
    clientMessageId: {
      type: String,
      default: null,
    },
    // Emoji reactions (Matches the heart reaction emoji on chat bubbles in UI screenshots)
    reactions: [MessageReactionSchema],
    // Status interaction context: when someone reacts to / comments on a
    // profile status, the chat message carries the exact status reference so
    // tapping the bubble can reopen that status.
    statusId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Status',
      default: null,
      index: true,
    },
    statusAction: {
      type: String,
      enum: ['reaction', 'comment'],
      default: null,
    },
    statusReaction: {
      type: String,
      default: '',
      maxlength: 10,
    },
    statusComment: {
      type: String,
      default: '',
      maxlength: 500,
    },
    // Snapshot of the status caption/type, so the bubble stays readable even
    // after the status is replaced or removed.
    statusPreview: {
      type: String,
      default: '',
      maxlength: 200,
    },
    statusType: {
      type: String,
      default: '',
      maxlength: 20,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Ensure at least text, imageUrl or fileUrl is provided
MessageSchema.pre('validate', function (next) {
  if (!this.text && !this.imageUrl && !this.fileUrl) {
    this.invalidate('text', 'Either message text, imageUrl or fileUrl is required');
  }
  next();
});

// Compound indexes for fetching chat history, delta sync, and polling unread messages
MessageSchema.index({ chatId: 1, timestamp: -1 });
MessageSchema.index({ chatId: 1, updatedAt: 1 });
MessageSchema.index({ chatId: 1, isRead: 1 });
MessageSchema.index({ senderId: 1, timestamp: -1 });
// Exact shape of the SSE db-sync poll in api/sse-handler.js
// ({ chatId: { $in }, senderId: { $ne }, createdAt: { $gt } }) so the 300ms
// safety-net query never falls back to a scan.
MessageSchema.index({ chatId: 1, senderId: 1, createdAt: -1 });
MessageSchema.index(
  { chatId: 1, senderId: 1, clientMessageId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientMessageId: { $type: 'string' } },
  }
);

module.exports =
  mongoose.models.Message || mongoose.model('Message', MessageSchema);
