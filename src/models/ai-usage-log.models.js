import mongoose, { Schema } from "mongoose";

const aiUsageLogSchema = new Schema(
  {
    feature: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    model: {
      type: String,
      required: true,
      trim: true,
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    inputTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    outputTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    cachedTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    durationMs: {
      type: Number,
      default: 0,
      min: 0,
    },
    estimatedCostUsd: {
      type: Number,
      default: 0,
      min: 0,
    },
    cacheHit: {
      type: Boolean,
      default: false,
    },
    success: {
      type: Boolean,
      default: true,
    },
    errorReason: {
      type: String,
      trim: true,
    },
  },
  { timestamps: true }
);

aiUsageLogSchema.index({ createdAt: -1 });
aiUsageLogSchema.index({ feature: 1, createdAt: -1 });
aiUsageLogSchema.index({ user: 1, createdAt: -1 });

export const AIUsageLog = mongoose.model("AIUsageLog", aiUsageLogSchema);
