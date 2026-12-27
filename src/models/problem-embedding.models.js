import mongoose, { Schema } from "mongoose";

const problemEmbeddingSchema = new Schema(
  {
    problem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      required: true,
      unique: true,
    },
    embedding: {
      type: [Number],
      default: [],
    },
    dimensions: {
      type: Number,
      default: 768,
    },
    model: {
      type: String,
      required: true,
      trim: true,
    },
    contentHash: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    contentVersion: {
      type: String,
      default: "v1",
      trim: true,
    },
    status: {
      type: String,
      enum: ["ready", "failed"],
      default: "ready",
      index: true,
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    generatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

problemEmbeddingSchema.index({ model: 1, status: 1 });

export const ProblemEmbedding = mongoose.model("ProblemEmbedding", problemEmbeddingSchema);
