import mongoose, { Schema } from "mongoose";

export const RECOMMENDATION_FEEDBACK_TYPES = [
  "interested",
  "not_interested",
  "not_relevant",
];

const recommendationFeedbackSchema = new Schema(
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
    feedback: {
      type: String,
      enum: RECOMMENDATION_FEEDBACK_TYPES,
      required: true,
    },
    problemCategory: {
      type: String,
      trim: true,
    },
  },
  { timestamps: true }
);

recommendationFeedbackSchema.index({ user: 1, problem: 1 }, { unique: true });
recommendationFeedbackSchema.index({ user: 1, updatedAt: -1 });

export const RecommendationFeedback = mongoose.model(
  "RecommendationFeedback",
  recommendationFeedbackSchema
);
