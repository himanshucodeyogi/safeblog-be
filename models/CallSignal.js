const mongoose = require('mongoose');

/**
 * One WebRTC signalling message travelling between the two people of a call.
 *
 * Why a collection and not just the in-memory SSE registry: the backend runs
 * as several independent nodes (Cloudflare accounts) and the caller and the
 * callee are usually connected to DIFFERENT nodes. Everything the two phones
 * need to say to each other is therefore written to MongoDB, and every node's
 * SSE stream polls it (same pattern as chat messages), while the same-node
 * path additionally gets it pushed instantly through sseService.
 *
 * kinds:
 *   invite  – "you are being called" (carries the serialized call)
 *   offer   – SDP offer from the caller
 *   answer  – SDP answer from the callee
 *   ice     – batch of ICE candidates
 *   status  – call state change (accepted / declined / missed / ended)
 *
 * Rows are throw-away: a TTL index removes them 15 minutes after creation.
 */
const CallSignalSchema = new mongoose.Schema(
  {
    callId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CallLog',
      required: true,
      index: true,
    },
    fromUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    toUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    kind: {
      type: String,
      enum: ['invite', 'offer', 'answer', 'ice', 'status'],
      required: true,
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      expires: 15 * 60,
    },
  },
  { versionKey: false }
);

// The SSE stream's hot query: "signals for me newer than X".
CallSignalSchema.index({ toUserId: 1, createdAt: 1 });

module.exports =
  mongoose.models.CallSignal || mongoose.model('CallSignal', CallSignalSchema);
