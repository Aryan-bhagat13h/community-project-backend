import mongoose, { Schema } from "mongoose";
import {
  ATTEMPT_REVIEW_STATUSES,
  EVIDENCE_QUALITY_LABELS,
  FAILURE_CATEGORIES,
  FAILURE_IMPACT_LEVELS,
  KNOWLEDGE_MEMORY_VERSION,
  OUTCOME_STATUSES,
  VISIBILITY_LEVELS,
} from "../config/knowledge-memory.config.js";

const failureReasonSchema = new Schema(
  {
    _id: false,
    category: {
      type: String,
      enum: FAILURE_CATEGORIES,
      required: true,
    },
    description: {
      type: String,
      trim: true,
      required: true,
      maxlength: 1000,
    },
    supportingEvidence: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    observedCondition: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    impactLevel: {
      type: String,
      enum: FAILURE_IMPACT_LEVELS,
      default: "moderate",
    },
    confidenceStatus: {
      type: String,
      enum: ["user_reported", "evidence_supported", "ai_suggested", "reviewer_confirmed"],
      default: "user_reported",
    },
    reviewerConfirmed: {
      type: Boolean,
      default: false,
    },
  },
  { _id: false }
);

const evidenceRefSchema = new Schema(
  {
    _id: false,
    title: { type: String, trim: true, maxlength: 150 },
    url: { type: String, trim: true, maxlength: 1000 },
    type: {
      type: String,
      enum: ["document", "screenshot", "measurement", "test_report", "link", "other"],
      default: "document",
    },
    notes: { type: String, trim: true, maxlength: 400 },
  },
  { _id: false }
);

const metricSchema = new Schema(
  {
    _id: false,
    name: { type: String, trim: true, required: true, maxlength: 80 },
    value: { type: Number, required: true },
    unit: { type: String, trim: true, maxlength: 40 },
    condition: { type: String, trim: true, maxlength: 200 },
  },
  { _id: false }
);

const reviewHistorySchema = new Schema(
  {
    _id: false,
    reviewer: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: { type: Date, default: Date.now },
    decision: {
      type: String,
      enum: [...ATTEMPT_REVIEW_STATUSES, "inconclusive"],
    },
    previousStatus: { type: String, trim: true },
    comments: { type: String, trim: true, maxlength: 1000 },
    evidenceConsidered: { type: [String], default: [] },
    recordVersion: { type: Number },
  },
  { _id: false }
);

const versionHistorySchema = new Schema(
  {
    _id: false,
    version: { type: Number, required: true },
    changedFields: { type: [String], default: [] },
    changedBy: { type: Schema.Types.ObjectId, ref: "User" },
    changedAt: { type: Date, default: Date.now },
    changeReason: { type: String, trim: true, maxlength: 400 },
    snapshot: { type: Schema.Types.Mixed },
  },
  { _id: false }
);

const solutionAttemptSchema = new Schema(
  {
    problem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      required: true,
      index: true,
    },
    project: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      required: true,
      index: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    parentAttempt: {
      type: Schema.Types.ObjectId,
      ref: "SolutionAttempt",
    },

    attemptTitle: {
      type: String,
      trim: true,
      required: true,
      minlength: 3,
      maxlength: 160,
    },
    approachDescription: {
      type: String,
      trim: true,
      required: true,
      maxlength: 3000,
    },
    objective: {
      type: String,
      trim: true,
      maxlength: 1500,
    },
    methodology: {
      type: String,
      trim: true,
      maxlength: 2500,
    },
    domain: {
      type: String,
      trim: true,
      index: true,
    },

    technologiesUsed: {
      type: [{ type: String, trim: true }],
      default: [],
    },
    skillsUsed: {
      type: [{ type: String, trim: true }],
      default: [],
    },
    resourcesUsed: {
      type: [{ type: String, trim: true }],
      default: [],
    },

    experimentalConditions: {
      environment: { type: String, trim: true, maxlength: 500 },
      datasetCharacteristics: { type: String, trim: true, maxlength: 500 },
      hardwareSpecs: { type: String, trim: true, maxlength: 500 },
      softwareVersions: { type: String, trim: true, maxlength: 300 },
      budgetConstraints: { type: String, trim: true, maxlength: 300 },
      experimentalDuration: { type: String, trim: true, maxlength: 200 },
      testingConditions: { type: String, trim: true, maxlength: 500 },
      inputParameters: { type: String, trim: true, maxlength: 500 },
      performanceRequirements: { type: String, trim: true, maxlength: 400 },
      resourceAvailability: { type: String, trim: true, maxlength: 400 },
      customConstraints: { type: Schema.Types.Mixed, default: {} },
    },

    expectedOutcome: {
      type: String,
      trim: true,
      maxlength: 1500,
    },
    actualOutcome: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    outcomeStatus: {
      type: String,
      enum: OUTCOME_STATUSES,
      default: "planned",
      index: true,
    },

    failureReasons: {
      type: [failureReasonSchema],
      default: [],
    },
    limitations: {
      type: [{ type: String, trim: true, maxlength: 600 }],
      default: [],
    },
    lessonsLearned: {
      type: [{ type: String, trim: true, maxlength: 600 }],
      default: [],
    },
    suggestedImprovements: {
      type: [{ type: String, trim: true, maxlength: 600 }],
      default: [],
    },

    measurements: {
      type: [metricSchema],
      default: [],
    },
    evidenceReferences: {
      type: [evidenceRefSchema],
      default: [],
    },
    relatedTestReports: [
      {
        type: Schema.Types.ObjectId,
        ref: "TestReport",
      },
    ],
    evidenceQuality: {
      type: String,
      enum: EVIDENCE_QUALITY_LABELS,
      default: "insufficient_evidence",
      index: true,
    },
    independentlyReproduced: {
      type: Boolean,
      default: false,
    },

    rootCauseAnalysis: {
      observedFailure: { type: String, trim: true, maxlength: 800 },
      immediateCause: { type: String, trim: true, maxlength: 800 },
      contributingFactors: { type: [String], default: [] },
      possibleUnderlyingCause: { type: String, trim: true, maxlength: 800 },
      supportingEvidence: { type: [String], default: [] },
      alternativeExplanations: { type: [String], default: [] },
      verificationSteps: { type: [String], default: [] },
      uncertaintyNote: { type: String, trim: true, maxlength: 500 },
      validatedByFaculty: { type: Boolean, default: false },
    },

    aiAnalysis: {
      observedFindings: { type: [Schema.Types.Mixed], default: [] },
      suggestedFailureCategories: { type: [String], default: [] },
      hypotheses: { type: [Schema.Types.Mixed], default: [] },
      lessons: { type: [String], default: [] },
      suggestedImprovements: { type: [String], default: [] },
      missingInformation: { type: [String], default: [] },
      model: { type: String, trim: true },
      contentHash: { type: String, trim: true },
      analyzedAt: { type: Date },
      confirmedByUser: { type: Boolean, default: false },
    },

    visibility: {
      type: String,
      enum: VISIBILITY_LEVELS,
      default: "team",
      index: true,
    },
    reviewStatus: {
      type: String,
      enum: ATTEMPT_REVIEW_STATUSES,
      default: "draft",
      index: true,
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    reviewedAt: {
      type: Date,
    },
    reviewComments: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    reviewHistory: {
      type: [reviewHistorySchema],
      default: [],
    },
    warningAcknowledgements: [
      {
        _id: false,
        referencedAttempt: { type: Schema.Types.ObjectId, ref: "SolutionAttempt" },
        differenceExplanation: { type: String, trim: true, maxlength: 600 },
        acknowledgedBy: { type: Schema.Types.ObjectId, ref: "User" },
        acknowledgedAt: { type: Date, default: Date.now },
      },
    ],

    embedding: {
      type: [Number],
      default: undefined,
      select: false,
    },
    embeddingContentHash: {
      type: String,
      trim: true,
    },
    algorithmVersion: {
      type: String,
      default: KNOWLEDGE_MEMORY_VERSION,
    },
    version: {
      type: Number,
      default: 1,
      min: 1,
    },
    versionHistory: {
      type: [versionHistorySchema],
      default: [],
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    deletedAt: {
      type: Date,
    },
  },
  { timestamps: true }
);

solutionAttemptSchema.index({ problem: 1, visibility: 1, outcomeStatus: 1, createdAt: -1 });
solutionAttemptSchema.index({ project: 1, isDeleted: 1, createdAt: -1 });
solutionAttemptSchema.index({ team: 1, isDeleted: 1, createdAt: -1 });
solutionAttemptSchema.index({ "failureReasons.category": 1, visibility: 1 });
solutionAttemptSchema.index({ technologiesUsed: 1 });
solutionAttemptSchema.index({ reviewStatus: 1, createdAt: -1 });

export const SolutionAttempt = mongoose.model("SolutionAttempt", solutionAttemptSchema);
