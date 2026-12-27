import mongoose, { Schema } from "mongoose";
import { EXPERIMENT_TYPES } from "../config/validation.config.js";

const evidenceProvenanceSchema = new Schema(
  {
    title: { type: String, trim: true, required: true, maxlength: 200 },
    evidenceType: {
      type: String,
      enum: [
        "report",
        "photo",
        "csv",
        "simulation_output",
        "chart",
        "paper",
        "video",
        "repository",
        "measurement",
        "expert_note",
      ],
      default: "report",
    },
    url: { type: String, trim: true, maxlength: 1000 },
    publicId: { type: String, trim: true },
    source: {
      type: String,
      enum: ["uploaded", "manual_entry", "simulation", "field_test", "external_link"],
      default: "manual_entry",
    },
    contentHash: { type: String, trim: true },
    methodology: { type: String, trim: true, maxlength: 500 },
    verificationStatus: {
      type: String,
      enum: ["unverified", "reviewed", "verified", "disputed"],
      default: "unverified",
    },
    reviewerComments: { type: String, trim: true, maxlength: 500 },
    version: { type: Number, default: 1 },
    submittedBy: { type: Schema.Types.ObjectId, ref: "User" },
    submittedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const metricSchema = new Schema(
  {
    _id: false,
    name: { type: String, trim: true, required: true, maxlength: 120 },
    unit: { type: String, trim: true, maxlength: 40 },
    direction: {
      type: String,
      enum: ["higher_is_better", "lower_is_better", "target_range"],
      default: "higher_is_better",
    },
    targetValue: { type: Number },
    baselineValue: { type: Number },
    baselineSource: {
      type: String,
      enum: ["controlled_experiment", "existing_method", "published_literature", "previous_version"],
      default: "controlled_experiment",
    },
    observedValue: { type: Number },
    sampleSize: { type: Number, min: 0 },
    comparisonResult: { type: Schema.Types.Mixed, default: null },
  },
  { _id: false }
);

const validationExperimentSchema = new Schema(
  {
    validation: {
      type: Schema.Types.ObjectId,
      ref: "SolutionValidation",
      required: true,
      index: true,
    },
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    hypothesis: { type: Schema.Types.ObjectId, ref: "ResearchHypothesis" },
    solutionVersion: { type: String, trim: true, default: "1.0" },
    title: { type: String, trim: true, required: true, maxlength: 200 },
    experimentCode: { type: String, trim: true, maxlength: 60 },
    experimentType: { type: String, enum: EXPERIMENT_TYPES, default: "prototype_testing" },
    objective: { type: String, trim: true, maxlength: 1200 },
    methodology: { type: String, trim: true, maxlength: 2000 },
    controlledVariables: { type: [String], default: [] },
    environment: { type: String, trim: true, maxlength: 500 },
    rawTrials: { type: [Number], default: [] },
    trialUnit: { type: String, trim: true, maxlength: 40 },
    trialStatistics: { type: Schema.Types.Mixed, default: null },
    metrics: { type: [metricSchema], default: [] },
    evidence: { type: [evidenceProvenanceSchema], default: [] },
    observations: { type: String, trim: true, maxlength: 2000 },
    limitations: { type: String, trim: true, maxlength: 1500 },
    status: {
      type: String,
      enum: ["draft", "in_progress", "completed", "inconclusive", "failed", "submitted"],
      default: "draft",
      index: true,
    },
    linkedSolutionAttempt: { type: Schema.Types.ObjectId, ref: "SolutionAttempt" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

export const ValidationExperiment = mongoose.model(
  "ValidationExperiment",
  validationExperimentSchema
);
