import mongoose, { Schema } from "mongoose";
import { CONTINUATION_REQUEST_STATUSES } from "../config/continuity.config.js";

const continuationRequestSchema = new Schema(
  {
    sourceProject: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    continuity: {
      type: Schema.Types.ObjectId,
      ref: "ProjectContinuity",
      required: true,
      index: true,
    },
    requestingTeam: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      required: true,
      index: true,
    },
    requestedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    proposedMentor: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    continuationProposal: {
      type: String,
      trim: true,
      required: true,
      maxlength: 2500,
    },
    plannedImprovements: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      default: [],
    },
    proposedMethodology: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    requiredResources: {
      type: [{ type: String, trim: true, maxlength: 300 }],
      default: [],
    },
    expectedOutcomes: {
      type: String,
      trim: true,
      maxlength: 1500,
    },
    acknowledgedLimitations: {
      type: Boolean,
      default: false,
    },
    requestStatus: {
      type: String,
      enum: CONTINUATION_REQUEST_STATUSES,
      default: "submitted",
      index: true,
    },
    reviewer: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    reviewComments: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    reviewedAt: {
      type: Date,
    },
    createdContinuationProject: {
      type: Schema.Types.ObjectId,
      ref: "Project",
    },
  },
  { timestamps: true }
);

continuationRequestSchema.index(
  { continuity: 1, requestingTeam: 1 },
  {
    unique: true,
    partialFilterExpression: {
      requestStatus: { $in: ["draft", "submitted", "under_review", "changes_requested", "approved"] },
    },
  }
);

export const ContinuationRequest = mongoose.model("ContinuationRequest", continuationRequestSchema);
