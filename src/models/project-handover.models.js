import mongoose, { Schema } from "mongoose";
import {
  HANDOVER_REVIEW_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
} from "../config/continuity.config.js";

const backlogTaskSchema = new Schema(
  {
    _id: false,
    title: { type: String, trim: true, required: true, maxlength: 180 },
    description: { type: String, trim: true, maxlength: 800 },
    sourceReference: { type: String, trim: true, maxlength: 160 },
    priority: { type: String, enum: TASK_PRIORITIES, default: "medium" },
    requiredSkills: { type: [String], default: [] },
    dependencies: { type: [String], default: [] },
    acceptanceCriteria: { type: String, trim: true, maxlength: 400 },
    status: { type: String, enum: TASK_STATUSES, default: "pending" },
    aiSuggested: { type: Boolean, default: false },
  },
  { _id: false }
);

const contributionRefSchema = new Schema(
  {
    _id: false,
    user: { type: Schema.Types.ObjectId, ref: "User" },
    team: { type: Schema.Types.ObjectId, ref: "Team" },
    academicYear: { type: String, trim: true },
    contributionArea: { type: String, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 500 },
    recordedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const projectHandoverSchema = new Schema(
  {
    project: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    continuity: {
      type: Schema.Types.ObjectId,
      ref: "ProjectContinuity",
      index: true,
    },
    version: {
      type: Number,
      default: 1,
      min: 1,
    },
    projectOverview: {
      title: { type: String, trim: true },
      problemStatement: { type: String, trim: true },
      scope: { type: String, trim: true },
      academicYear: { type: String, trim: true },
      originalTeamName: { type: String, trim: true },
      mentorName: { type: String, trim: true },
    },
    objectives: { type: [String], default: [] },
    architectureSummary: { type: String, trim: true, maxlength: 3000 },
    installationInstructions: { type: String, trim: true, maxlength: 2500 },
    envConfigNotes: { type: String, trim: true, maxlength: 1500 },
    technologyStack: { type: [String], default: [] },
    repositoryReferences: { type: [String], default: [] },
    documentationReferences: { type: [String], default: [] },
    deploymentReferences: { type: [String], default: [] },
    completedModules: { type: [String], default: [] },
    incompleteModules: { type: [String], default: [] },
    pendingTasks: { type: [backlogTaskSchema], default: [] },
    knownIssues: { type: [String], default: [] },
    solutionAttemptReferences: [{ type: Schema.Types.ObjectId, ref: "SolutionAttempt" }],
    testReportReferences: [{ type: Schema.Types.ObjectId, ref: "TestReport" }],
    lessonReferences: [{ type: Schema.Types.ObjectId, ref: "LessonLearned" }],
    evidenceReferences: { type: [Schema.Types.Mixed], default: [] },
    resourceRequirements: { type: [String], default: [] },
    recommendedNextSteps: { type: [String], default: [] },
    mentorFeedback: { type: String, trim: true, maxlength: 2000 },
    contributionReferences: { type: [contributionRefSchema], default: [] },
    readiness: {
      overallScore: { type: Number, default: 0, min: 0, max: 100 },
      factorScores: { type: Schema.Types.Mixed, default: {} },
      missingInformation: { type: [String], default: [] },
      recommendations: { type: [String], default: [] },
    },
    aiDraftSummary: {
      type: Schema.Types.Mixed,
      default: null,
    },
    sourceContentHash: { type: String, trim: true },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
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
    reviewStatus: {
      type: String,
      enum: HANDOVER_REVIEW_STATUSES,
      default: "draft",
      index: true,
    },
    visibility: {
      type: String,
      enum: ["private", "institution", "public"],
      default: "institution",
    },
    snapshotTimestamp: {
      type: Date,
      default: Date.now,
    },
    versionHistory: [
      {
        _id: false,
        version: { type: Number },
        changedBy: { type: Schema.Types.ObjectId, ref: "User" },
        changedAt: { type: Date, default: Date.now },
        note: { type: String, trim: true },
      },
    ],
  },
  { timestamps: true }
);

projectHandoverSchema.index({ project: 1, version: -1 });

export const ProjectHandover = mongoose.model("ProjectHandover", projectHandoverSchema);
