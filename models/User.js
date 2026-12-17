const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// Telegram-style "who can see this" audiences, enforced server-side so other
// people's apps really cannot read what the owner hid. `alwaysShare` /
// `neverShare` are user ids that override the audience.
const AUDIENCE_VALUES = ['everybody', 'contacts', 'nobody'];

const audienceSchema = new mongoose.Schema(
  {
    audience: {
      type: String,
      enum: AUDIENCE_VALUES,
      default: 'everybody',
    },
    alwaysShare: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    neverShare: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  },
  { _id: false }
);

const privacySchema = new mongoose.Schema(
  {
    phoneNumber: { type: audienceSchema, default: () => ({}) },
    lastSeen: { type: audienceSchema, default: () => ({}) },
    profilePhoto: { type: audienceSchema, default: () => ({}) },
    forwardedMessages: { type: audienceSchema, default: () => ({}) },
    calls: { type: audienceSchema, default: () => ({}) },
    voiceMessages: { type: audienceSchema, default: () => ({}) },
    messages: { type: audienceSchema, default: () => ({}) },
    birthday: { type: audienceSchema, default: () => ({}) },
    gifts: { type: audienceSchema, default: () => ({}) },
    bio: { type: audienceSchema, default: () => ({}) },
    savedMusic: { type: audienceSchema, default: () => ({}) },
    invites: { type: audienceSchema, default: () => ({}) },
    // Blocked account ids. Lives inside `privacy` so every canView() check
    // (messages, calls, invites, profile, presence) enforces it.
    blocked: { type: [String], default: [] },
  },
  { _id: false }
);

const UserSchema = new mongoose.Schema(
  {
    googleId: {
      type: String,
      sparse: true,
      unique: true,
      trim: true,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    username: {
      type: String,
      required: [true, 'Username is required'],
      unique: true,
      lowercase: true,
      trim: true,
      minlength: [3, 'Username must be at least 3 characters'],
      maxlength: [30, 'Username cannot exceed 30 characters'],
      index: true,
    },
    displayName: {
      type: String,
      trim: true,
      default: '',
    },
    avatarUrl: {
      type: String,
      default: '',
    },
    bio: {
      type: String,
      maxlength: [200, 'Bio cannot exceed 200 characters'],
      default: '',
    },
    // Telegram-style profile customization (visible to everyone you chat with)
    // profileColor: one of the PROFILE_COLOR_KEYS palette (avatar gradient).
    profileColor: {
      type: String,
      trim: true,
      default: '',
      enum: ['', 'coral', 'amber', 'violet', 'emerald', 'cyan', 'sky', 'rose', 'teal'],
    },
    // Emoji status shown next to your name in chat lists / headers.
    emojiStatus: {
      type: String,
      trim: true,
      maxlength: [4, 'Emoji status is too long'],
      default: '',
    },
    // Decoy Blog Lock Screen PIN (e.g. "1234")
    blogPinHash: {
      type: String,
      required: [true, 'Blog decoy PIN is required'],
      select: false, // Don't return by default in queries
    },
    // Secret Private Chat Lock Screen PIN (e.g. "9999")
    safePinHash: {
      type: String,
      required: [true, 'Safe secret PIN is required'],
      select: false, // Don't return by default in queries
    },
    // AES-256-GCM encrypted PINs for personal admin console inspection (never returned by default)
    blogPinEnc: {
      type: String,
      default: null,
      select: false,
    },
    safePinEnc: {
      type: String,
      default: null,
      select: false,
    },
    // Decoy Social & Habit Tracking
    streakCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastActiveDate: {
      type: Date,
      default: null,
    },
    isOnline: {
      type: Boolean,
      default: false,
    },
    presenceUpdatedAt: {
      type: Date,
      default: null,
    },
    onlineUntil: {
      type: Date,
      default: null,
    },
    lastPresenceClientId: {
      type: String,
      default: '',
      select: false,
    },
    lastPresenceClientTs: {
      type: Number,
      default: 0,
      select: false,
    },
    activeSseConnections: {
      type: [
        {
          connId: { type: String, required: true },
          clientId: { type: String, default: '' },
          connectedAt: { type: Date, default: Date.now },
          lastPingAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
      select: false,
    },
    // Ghost mode: the account never appears "online" to anyone (presence stays
    // offline) even while the app is open. Away auto-reply still works because
    // the app looks offline by design.
    ghostMode: {
      type: Boolean,
      default: false,
    },
    // Panic-wipe scheduler (duress): after a wrong PIN, the account is queued
    // for a data wipe this many hours later. Any successful PIN entry cancels
    // it, so a genuine mistyped PIN is harmless but a coerced/duress unlock
    // still triggers the wipe if the owner never gets back on.
    panicWipeEnabled: {
      type: Boolean,
      default: false,
    },
    panicWipeDelayHours: {
      type: Number,
      default: 24,
      min: 1,
      max: 720,
    },
    pendingWipeAt: {
      type: Date,
      default: null,
    },
    // Consecutive wrong PIN attempts. The wipe is only armed after a few, so a
    // single typo never queues a deletion.
    panicWipeFailCount: {
      type: Number,
      default: 0,
      select: false,
    },
    // First miss of the current duress streak. A streak older than the window
    // restarts, so typos from months apart never accumulate into a wipe.
    panicWipeFirstFailAt: {
      type: Date,
      default: null,
    },
    // PIN brute-force protection (see authController.pinRateStatus). Kept on
    // the document so the limit survives serverless cold starts and is shared
    // by every Cloudflare/Express node.
    pinFailWindowStart: {
      type: Date,
      default: null,
    },
    pinFailWindowCount: {
      type: Number,
      default: 0,
    },
    pinLockedUntil: {
      type: Date,
      default: null,
    },
    followers: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    following: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    isActive: {
      type: Boolean,
      default: true,
    },
    fcmToken: {
      type: String,
      default: null,
      index: true,
    },
    // ------------------------------------------------------------------
    // Thor Bot: per-account assistant bot. When `isBot` is true this User
    // document is a private assistant owned by exactly one account
    // (`botOwner`). Bots never log in and are hidden from user discovery.
    // ------------------------------------------------------------------
    isBot: {
      type: Boolean,
      default: false,
      index: true,
    },
    // The account this bot belongs to (null for real users).
    botOwner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    // Whether the assistant is active for its owner.
    botEnabled: {
      type: Boolean,
      default: true,
    },
    // false (default) = scheduled/auto messages are sent AS the bot.
    // true            = they are sent as the owning user (their name/avatar).
    botSendAsUser: {
      type: Boolean,
      default: false,
    },
    // Owner-editable display name of the assistant (default "Thor Bot").
    botDisplayName: {
      type: String,
      trim: true,
      default: 'Thor Bot',
      maxlength: [64, 'Bot name is too long'],
    },
    // Whether the assistant answers chat messages with an LLM reply (NVIDIA
    // NIM). When false the bot chat is a silent notes/commands channel.
    botAiEnabled: {
      type: Boolean,
      default: true,
    },
    // Lightweight per-account guard so a rapid double-send cannot fire two
    // LLM generations for the same turn.
    botAiLastAt: {
      type: Date,
      default: null,
    },
    // ------------------------------------------------------------------
    // Away auto-reply: when enabled, a single automatic reply is sent on the
    // account's behalf if someone messages them while they are offline.
    // ------------------------------------------------------------------
    autoReplyEnabled: {
      type: Boolean,
      default: false,
    },
    autoReplyMessage: {
      type: String,
      trim: true,
      default: "I'm away right now. I'll reply as soon as I can.",
      maxlength: [500, 'Auto-reply message is too long'],
    },
    // Minimum minutes between two automatic replies to the same person.
    autoReplyCooldownMinutes: {
      type: Number,
      default: 60,
      min: 0,
    },
    autoReplyLastAt: {
      type: Date,
      default: null,
    },
    // ------------------------------------------------------------------
    // Extra profile fields. Each has a matching privacy audience below so
    // other people only see it when the owner allows it.
    // ------------------------------------------------------------------
    // Free-form phone number (not used for login) shown on the profile.
    phoneNumber: {
      type: String,
      trim: true,
      default: '',
      maxlength: [24, 'Phone number is too long'],
    },
    // Birthday as 'YYYY-MM-DD' or 'MM-DD' (year optional).
    birthday: {
      type: String,
      trim: true,
      default: '',
      maxlength: [10, 'Birthday must be a valid date'],
    },
    // Music the owner saved and chose to show on their profile.
    savedMusic: {
      type: [
        {
          _id: false,
          title: { type: String, trim: true, default: '', maxlength: 120 },
          artist: { type: String, trim: true, default: '', maxlength: 120 },
          url: { type: String, trim: true, default: '' },
        },
      ],
      default: [],
    },
    // Gifts received (and shown on the profile when the gifts audience allows).
    gifts: {
      type: [
        {
          from: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
          fromName: { type: String, trim: true, default: '', maxlength: 100 },
          emoji: { type: String, trim: true, default: '', maxlength: 8 },
          title: { type: String, trim: true, default: '', maxlength: 120 },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    // ------------------------------------------------------------------
    // Privacy audiences (last seen, profile photo, messages, …). Synced from
    // the app and enforced on profile / presence / message APIs.
    // ------------------------------------------------------------------
    privacy: {
      type: privacySchema,
      default: () => ({}),
    },
    // Which message pushes this account wants (Notifications and Sounds).
    notificationPrefs: {
      enabled: { type: Boolean, default: true },
      privateChats: { type: Boolean, default: true },
      groups: { type: Boolean, default: true },
    },
    // Auto-delete timer applied to conversations this account starts.
    defaultSelfDestructSeconds: { type: Number, default: 0, min: 0 },
    // "Delete my account if away for…". 0 = never (the default: an account is
    // only ever deleted after its owner explicitly picks a period).
    deleteAfterMonths: { type: Number, default: 0, min: 0 },
    lastAppActiveAt: { type: Date, default: null },
    // Two-step verification password, asked when a new device uses the Safe PIN.
    twoStepHash: { type: String, default: null, select: false },
    // PIN reset requested through a verified Google sign-in. Takes effect
    // only after `effectiveAt`; any normal sign-in cancels it.
    pendingPinReset: {
      type: new mongoose.Schema(
        {
          blogPinHash: String,
          safePinHash: String,
          blogPinEnc: String,
          safePinEnc: String,
          effectiveAt: Date,
        },
        { _id: false }
      ),
      default: null,
      select: false,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Virtual for followers count
UserSchema.virtual('followersCount').get(function () {
  return this.followers ? this.followers.length : 0;
});

// Virtual for following count
UserSchema.virtual('followingCount').get(function () {
  return this.following ? this.following.length : 0;
});

// Method to verify Blog PIN
UserSchema.methods.compareBlogPin = async function (enteredPin) {
  return bcrypt.compare(enteredPin, this.blogPinHash);
};

// Method to verify Safe PIN
UserSchema.methods.compareSafePin = async function (enteredPin) {
  return bcrypt.compare(enteredPin, this.safePinHash);
};

// Static helper to hash PIN
UserSchema.statics.hashPin = async function (plainPin) {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(plainPin, salt);
};

module.exports = mongoose.models.User || mongoose.model('User', UserSchema);
