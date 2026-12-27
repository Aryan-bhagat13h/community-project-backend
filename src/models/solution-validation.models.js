import mongoose, { Schema } from "mongoose";
import {
  CLAIM_STATUSES,
  GATE_STATUSES,
  REPRODUCIBILITY_STATUSES,
  REQUIREMENT_ALIGNMENT_STATUSES,
  REVIEW_RECOMMENDATIONS,
  VALIDATION_STATUSES,
} from "../config/validation.config.js";

const statusHistorySchema = new Schema(
  {
    _id: false,
    from: { type: String, enum: VALIDATION_STATUSES },
    to: { type: String, enum: VALIDATION_STATUSES, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    note: { type: String, trim: true, maxlength: 500 },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const traceabilitySchema = new Schema(
  {
    requirementName: { type: String, trim: true, required: true, maxlength: 200 },
    solutionComponent: { type: String, trim: true, maxlength: 300 },
    validationMetric: { type: String, trim: true, maxlength: 150 },
    evidenceRef: { type: String, trim: true, maxlength: 500 },
    status: {
      type: String,
      enum: REQUIREMENT_ALIGNMENT_STATUSES,
      default: "not_addressed",
    },
    reviewerVerified: { type: Boolean, default: false },
  },
  { _id: true }
);

const claimSchema = new Schema(
  {
    statement: { type: String, trim: true, required: true, maxlength: 600 },
    baselineValue: { type: String, trim: true, maxlength: 120 },
    proposedValue: { type: String, trim: true, maxlength: 120 },
    experimentId: { type: Schema.Types.ObjectId, ref: "ValidationExperiment" },
    evidenceRefs: { type: [String], default: [] },
    classification: {
      type: String,
      enum: CLAIM_STATUSES,
      default: "unsupported",
    },
    reviewerNotes: { type: String, trim: true, maxlength: 500 },
    reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: { type: Date },
  },
  { _id: true }
);

const gateSchema = new Schema(
  {
    _id: false,
    name: { type: String, trim: true, required: true },
    status: { type: String, enum: GATE_STATUSES, default: "pending" },
    reason: { type: String, trim: true, maxlength: 400 },
    evidenceRef: { type: String, trim: true, maxlength: 400 },
    reviewer: { type: Schema.Types.ObjectId, ref: "User" },
    updatedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const expertReviewSchema = new Schema(
  {
    reviewer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    recommendation: {
      type: String,
      enum: REVIEW_RECOMMENDATIONS,
      required: true,
    },
    comments: { type: String, trim: true, maxlength: 2000 },
    weaknesses: { type: [String], default: [] },
    requiredCorrections: { type: [String], default: [] },
    suggestedImprovements: { type: [String], default: [] },
    solutionVersion: { type: String, trim: true },
    reviewedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const solutionValidationSchema = new Schema(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    problem: { type: Schema.Types.ObjectId, ref: "Problem", index: true },
    solutionVersion: { type: String, trim: true, required: true, default: "1.0" },
    changeDescription: { type: String, trim: true, maxlength: 1000 },
    status: {
      type: String,
      enum: VALIDATION_STATUSES,
      default: "draft",
      index: true,
    },
    statusHistory: { type: [statusHistorySchema], default: [] },
    problemStatementSnapshot: { type: String, trim: true, maxlength: 2000 },
    successCriteria: { type: [String], default: [] },
    limitations: { type: [String], default: [] },
    assumptions: { type: [String], default: [] },
    traceabilityMatrix: { type: [traceabilitySchema], default: [] },
    claims: { type: [claimSchema], default: [] },
    gates: { type: [gateSchema], default: [] },
    reproducibility: {
      status: {
        type: String,
        enum: REPRODUCIBILITY_STATUSES,
        default: "not_assessed",
      },
      softwareVersions: { type: String, trim: true, maxlength: 500 },
      hardwareConfig: { type: String, trim: true, maxlength: 500 },
      datasetVersion: { type: String, trim: true, maxlength: 200 },
      commitRef: { type: String, trim: true, maxlength: 120 },
      randomSeed: { type: String, trim: true, maxlength: 80 },
      instructions: { type: String, trim: true, maxlength: 2000 },
      verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
      verifiedAt: { type: Date },
    },
    expertReviews: { type: [expertReviewSchema], default: [] },
    assessmentSnapshot: { type: Schema.Types.Mixed, default: null },
    aiAnalysisDraft: { type: Schema.Types.Mixed, default: null },
    operatingScope: { type: String, trim: true, maxlength: 600 },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

solutionValidationSchema.index({ project: 1, solutionVersion: 1 }, { unique: true });

export const SolutionValidation = mongoose.model("SolutionValidation", solutionValidationSchema);
