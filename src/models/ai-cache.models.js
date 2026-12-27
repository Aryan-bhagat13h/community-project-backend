import mongoose, { Schema } from "mongoose";

const aiCacheSchema = new Schema(
  {
    cacheKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    feature: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    model: {
      type: String,
      trim: true,
    },
    payload: {
      type: Schema.Types.Mixed,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

aiCacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AICache = mongoose.model("AICache", aiCacheSchema);
