import mongoose, { Schema } from "mongoose";

export const INTERACTION_TYPES = [
  "view",
  "bookmark",
  "adopt",
  "proposal_submitted",
];

const problemInteractionSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    problem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      required: true,
    },
    interactionType: {
      type: String,
      enum: INTERACTION_TYPES,
      required: true,
    },
    problemCategory: {
      type: String,
      trim: true,
    },
    count: {
      type: Number,
      default: 1,
      min: 1,
    },
    lastInteractedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

problemInteractionSchema.index(
  { user: 1, problem: 1, interactionType: 1 },
  { unique: true }
);
problemInteractionSchema.index({ user: 1, lastInteractedAt: -1 });

export const ProblemInteraction = mongoose.model(
  "ProblemInteraction",
  problemInteractionSchema
);
