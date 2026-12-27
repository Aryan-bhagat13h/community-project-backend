import mongoose, { Schema } from "mongoose";

export const RELATIONSHIP_TYPES = [
  "potential_duplicate",
  "closely_related",
  "cross_domain",
];

export const DUPLICATE_REVIEW_STATUSES = [
  "none",
  "pending_review",
  "confirmed_duplicate",
  "dismissed",
];

const problemRelationshipSchema = new Schema(
  {
    sourceProblem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      required: true,
      index: true,
    },
    targetProblem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      required: true,
      index: true,
    },
    relationshipType: {
      type: String,
      enum: RELATIONSHIP_TYPES,
      required: true,
      index: true,
    },
    similarityScore: {
      type: Number,
      required: true,
      min: 0,
      max: 1,
    },
    scoreBreakdown: {
      semantic: { type: Number, default: 0 },
      title: { type: Number, default: 0 },
      description: { type: Number, default: 0 },
      category: { type: Number, default: 0 },
      skills: { type: Number, default: 0 },
      departments: { type: Number, default: 0 },
    },
    scoringVersion: {
      type: String,
      default: "v1.0",
      trim: true,
    },
    explanation: {
      type: String,
      trim: true,
      maxlength: 400,
    },
    duplicateStatus: {
      type: String,
      enum: DUPLICATE_REVIEW_STATUSES,
      default: "none",
      index: true,
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    reviewedAt: {
      type: Date,
    },
    reviewNote: {
      type: String,
      trim: true,
      maxlength: 500,
    },
  },
  { timestamps: true }
);

problemRelationshipSchema.index(
  { sourceProblem: 1, targetProblem: 1 },
  { unique: true }
);
problemRelationshipSchema.index({ duplicateStatus: 1, similarityScore: -1 });

export const ProblemRelationship = mongoose.model(
  "ProblemRelationship",
  problemRelationshipSchema
);
