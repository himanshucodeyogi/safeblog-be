const mongoose = require('mongoose');

const PrivateChatSchema = new mongoose.Schema(
  {
    participants: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
      },
    ],
    lastMessage: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    // Cached preview for instant rendering in Telegram-style chat list
    lastMessagePreview: {
      type: String,
      default: '',
      maxlength: 250,
    },
    lastMessageSender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Live typing indicator (1-on-1 chat, so a single writer is enough).
    // `typingUntil` acts as a TTL: stale flags expire automatically so a
    // crashed/backgrounded app never leaves "typing..." stuck on screen.
    typingBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    typingUntil: {
      type: Date,
      default: null,
    },
    // Unread count tracking per participant: { "userId": 2 }
    unreadCounts: {
      type: Map,
      of: Number,
      default: {},
    },
    // Users who have archived this conversation (Matches "Archived Chats" folder in UI)
    archivedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    // Users who have muted notifications for this conversation (Matches mute icon in UI)
    mutedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    // Pinned chat to top of list by users
    pinnedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    // Pinned message inside conversation
    pinnedMessage: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null,
    },
    // Telegram-style LOCAL contact customization: each participant can rename
    // the OTHER participant (and set their emoji status / avatar color) in a
    // way only they can see. The real profile is never modified.
    // Keyed by the viewer's userId — one entry per participant.
    contactOverrides: [
      {
        userId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        },
        displayName: { type: String, trim: true, maxlength: 64, default: '' },
        emojiStatus: { type: String, trim: true, maxlength: 4, default: '' },
        profileColor: {
          type: String,
          trim: true,
          default: '',
          enum: ['', 'coral', 'amber', 'violet', 'emerald', 'cyan', 'sky', 'rose', 'teal'],
        },
      },
    ],
    // Self-destruct timer in seconds (0 = off, 30, 300, 3600, 86400)
    selfDestructTimer: {
      type: Number,
      default: 0,
    },
    // Chat classification / folder category (Matches Telegram top folder tabs)
    folder: {
      type: String,
      default: 'all',
      trim: true,
    },
    // Thor Bot: marks the per-account assistant conversation so the chat list
    // can always pin it to the very top and render a bot badge.
    isBotChat: {
      type: Boolean,
      default: false,
      index: true,
    },
    // The user who owns the assistant in this chat (null for normal chats).
    botOwner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    // ------------------------------------------------------------------
    // Group chat support. A PrivateChat is polymorphic: `isGroup` turns it
    // into a group conversation without a second message model, so messages,
    // SSE, fan-out, read receipts and presence all keep working unchanged.
    // Groups are joined ONLY through an invite code — there is no public
    // discovery. `visibility` only controls how the invite is shared.
    // ------------------------------------------------------------------
    isGroup: {
      type: Boolean,
      default: false,
      index: true,
    },
    groupName: {
      type: String,
      trim: true,
      default: '',
      maxlength: [100, 'Group name is too long'],
    },
    groupAvatarUrl: {
      type: String,
      default: '',
    },
    groupDescription: {
      type: String,
      trim: true,
      default: '',
      maxlength: [500, 'Group description is too long'],
    },
    groupAdmins: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    groupCreatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    groupVisibility: {
      type: String,
      enum: ['public', 'private'],
      default: 'private',
    },
    // Short invite code. Anyone with the code (a shareable link) can join.
    groupJoinCode: {
      type: String,
      default: null,
    },
    groupSettings: {
      // Posted as a system message to each new member.
      welcomeMessage: { type: String, trim: true, default: '', maxlength: 500 },
      // Case-insensitive list of blocked words.
      wordFilter: { type: [String], default: [] },
      // When true, messages containing a URL are rejected.
      blockLinks: { type: Boolean, default: false },
      // When true, only admins may post.
      onlyAdminsCanPost: { type: Boolean, default: false },
      // Pin the newest admin message automatically.
      autoPin: { type: Boolean, default: false },
    },
    // Sync tombstones so local-first mobile caches stay consistent when
    // messages are deleted or chat history is cleared.
    //
    // Legacy: a single global timestamp. It used to be set by ONE user's
    // "Clear history" tap, which wiped the other participant's local cache
    // too (see `clearedFor` below). Kept for old documents only — new clears
    // never write it.
    historyClearedAt: {
      type: Date,
      default: null,
    },
    // Per-viewer "Clear history". Clearing is delete-for-me: only the caller's
    // copy is hidden, the other participant keeps the whole conversation.
    // Each participant has at most one entry; the newest `at` is the viewer's
    // clear point (messages at or before it are not returned to them).
    clearedFor: [
      {
        _id: false,
        userId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        },
        at: { type: Date, default: Date.now },
      },
    ],
    // Per-viewer "Delete chat". The conversation is hidden from the viewer's
    // list; it is only hard-deleted (messages + chat) once EVERY participant
    // has deleted it, so one person tapping Delete can never destroy the
    // other person's history.
    deletedFor: [
      {
        _id: false,
        userId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        },
        at: { type: Date, default: Date.now },
      },
    ],
    deletedMessages: [
      {
        messageId: { type: String, required: true },
        deletedAt: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Indexes for fast retrieval by user and sort by recency
PrivateChatSchema.index({ participants: 1, lastMessageAt: -1 });
// Invite code lookup (unique only for groups that actually have a code).
PrivateChatSchema.index(
  { groupJoinCode: 1 },
  { unique: true, partialFilterExpression: { groupJoinCode: { $type: 'string' } } }
);

module.exports =
  mongoose.models.PrivateChat ||
  mongoose.model('PrivateChat', PrivateChatSchema);
