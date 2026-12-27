import mongoose, { Schema } from "mongoose";
import { STUDY_STATUSES } from "../config/research.config.js";

const studyQuestionSchema = new Schema(
  {
    code: { type: String, trim: true, required: true, maxlength: 20 },
    question: { type: String, trim: true, required: true, maxlength: 600 },
    nullHypothesis: { type: String, trim: true, maxlength: 600 },
    alternativeHypothesis: { type: String, trim: true, maxlength: 600 },
    primaryMetric: { type: String, trim: true, maxlength: 100 },
    secondaryMetrics: { type: [String], default: [] },
    protocolFrozen: { type: Boolean, default: false },
    frozenAt: { type: Date },
  },
  { _id: false }
);

const threatsToValiditySchema = new Schema(
  {
    _id: false,
    internal: { type: [String], default: [] },
    external: { type: [String], default: [] },
    construct: { type: [String], default: [] },
    conclusion: { type: [String], default: [] },
    mitigations: { type: [String], default: [] },
  },
  { _id: false }
);

const contributionSchema = new Schema(
  {
    title: { type: String, trim: true, required: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 1000 },
    baseline: { type: String, trim: true, maxlength: 300 },
    proposedImprovement: { type: String, trim: true, maxlength: 400 },
    supportingExperimentId: { type: Schema.Types.ObjectId, ref: "ExperimentRun" },
    noveltyStatus: {
      type: String,
      enum: ["candidate", "literature_checked", "evidence_supported", "disputed"],
      default: "candidate",
    },
  },
  { _id: true }
);

const researchStudySchema = new Schema(
  {
    title: { type: String, trim: true, required: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 2000, default: "" },
    status: { type: String, enum: STUDY_STATUSES, default: "draft", index: true },
    researchQuestions: { type: [studyQuestionSchema], default: [] },
    threatsToValidity: { type: threatsToValiditySchema, default: () => ({}) },
    contributions: { type: [contributionSchema], default: [] },
    ethicsApprovalRef: { type: String, trim: true, maxlength: 120 },
    consentProtocol: { type: String, trim: true, maxlength: 600 },
    version: { type: Number, default: 1, min: 1 },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

export const ResearchStudy = mongoose.model("ResearchStudy", researchStudySchema);
