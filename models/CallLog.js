const mongoose = require('mongoose');

/**
 * A single voice/video call attempt between two people, kept as history.
 *
 * The call flow is signalling-only (the app already opens its own media
 * channel): createCall honours the callee's "Who can call me" audience and
 * records the attempt, updateCall moves it through ringing → accepted /
 * declined / ended. The history is what the Calls tab lists.
 */
const CallLogSchema = new mongoose.Schema(
  {
    callerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    calleeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['voice', 'video'],
      default: 'voice',
    },
    status: {
      type: String,
      enum: ['ringing', 'accepted', 'declined', 'missed', 'ended'],
      default: 'ringing',
      index: true,
    },
    startedAt: {
      type: Date,
      default: Date.now,
    },
    endedAt: {
      type: Date,
      default: null,
    },
    durationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: true }
);

CallLogSchema.index({ callerId: 1, createdAt: -1 });
CallLogSchema.index({ calleeId: 1, createdAt: -1 });

module.exports =
  mongoose.models.CallLog || mongoose.model('CallLog', CallLogSchema);
