import mongoose, { Schema } from "mongoose";
import { SOLUTION_STATUSES } from "../config/workspace.config.js";

const solutionCommentSchema = new Schema(
  {
    author: { type: Schema.Types.ObjectId, ref: "User", required: true },
    body: { type: String, trim: true, required: true, maxlength: 1500 },
    isMentorFeedback: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const revisionSchema = new Schema(
  {
    _id: false,
    version: { type: Number, required: true },
    reviewStatus: { type: String, enum: SOLUTION_STATUSES },
    proposedApproach: { type: String, trim: true },
    technicalMethodology: { type: String, trim: true },
    changedBy: { type: Schema.Types.ObjectId, ref: "User" },
    note: { type: String, trim: true, maxlength: 400 },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const failureRecordSchema = new Schema(
  {
    _id: false,
    reasonForFailure: { type: String, trim: true, maxlength: 1500 },
    experimentalEvidence: { type: String, trim: true, maxlength: 1500 },
    lessonsLearned: { type: String, trim: true, maxlength: 1500 },
    possibleImprovements: { type: String, trim: true, maxlength: 1000 },
    alternativeApproaches: { type: String, trim: true, maxlength: 1000 },
    humanConfirmed: { type: Boolean, default: false },
    recordedBy: { type: Schema.Types.ObjectId, ref: "User" },
    recordedAt: { type: Date },
  },
  { _id: false }
);

const solutionApproachSchema = new Schema(
  {
    workspace: {
      type: Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    project: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    problem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      index: true,
    },
    title: {
      type: String,
      trim: true,
      required: true,
      maxlength: 200,
    },
    proposedApproach: {
      type: String,
      trim: true,
      required: true,
      maxlength: 3000,
    },
    technicalMethodology: {
      type: String,
      trim: true,
      maxlength: 2500,
      default: "",
    },
    expectedOutcome: {
      type: String,
      trim: true,
      maxlength: 1500,
      default: "",
    },
    requiredResources: {
      type: [{ type: String, trim: true, maxlength: 300 }],
      default: [],
    },
    potentialLimitations: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      default: [],
    },
    supportingEvidence: {
      type: [{ type: String, trim: true, maxlength: 500 }],
      default: [],
    },
    reviewStatus: {
      type: String,
      enum: SOLUTION_STATUSES,
      default: "proposed",
      index: true,
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    reviewNotes: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    reviewedAt: {
      type: Date,
    },
    version: {
      type: Number,
      default: 1,
      min: 1,
    },
    revisions: {
      type: [revisionSchema],
      default: [],
    },
    comments: {
      type: [solutionCommentSchema],
      default: [],
    },
    failureRecord: {
      type: failureRecordSchema,
      default: null,
    },
    linkedSolutionAttempt: {
      type: Schema.Types.ObjectId,
      ref: "SolutionAttempt",
    },
    proposedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  { timestamps: true }
);

solutionApproachSchema.index({ workspace: 1, reviewStatus: 1, createdAt: -1 });

export const SolutionApproach = mongoose.model("SolutionApproach", solutionApproachSchema);
