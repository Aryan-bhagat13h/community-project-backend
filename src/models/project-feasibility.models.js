import mongoose, { Schema } from "mongoose";

const facultyReviewSchema = new Schema(
  {
    _id: false,
    reviewer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    decision: {
      type: String,
      enum: ["approved", "revision_requested", "noted"],
      default: "noted",
    },
    technicalObservations: { type: String, trim: true, maxlength: 2000 },
    recommendedScopeChanges: { type: String, trim: true, maxlength: 1500 },
    missingExpertise: { type: [String], default: [] },
    suggestedResources: { type: [String], default: [] },
    reviewedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const projectFeasibilitySchema = new Schema(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    problem: { type: Schema.Types.ObjectId, ref: "Problem", index: true },
    team: { type: Schema.Types.ObjectId, ref: "Team", index: true },
    version: { type: Number, required: true, min: 1 },
    algorithmVersion: { type: String, trim: true, required: true },
    assessmentType: {
      type: String,
      enum: ["system_generated", "manual_adjusted", "faculty_reviewed"],
      default: "system_generated",
    },
    overallScore: { type: Number, min: 0, max: 100, default: null },
    interpretation: { type: String, trim: true },
    dimensionScores: { type: Schema.Types.Mixed, default: {} },
    weightsUsed: { type: Schema.Types.Mixed, default: {} },
    criticalBlockers: { type: [String], default: [] },
    assumptions: { type: [String], default: [] },
    missingInformation: { type: [String], default: [] },
    confidenceLevel: {
      type: String,
      enum: ["low", "moderate", "high"],
      default: "moderate",
    },
    recommendedImprovements: { type: [String], default: [] },
    financialInputs: {
      estimatedCost: { type: Number, min: 0 },
      availableBudget: { type: Number, min: 0 },
      currency: { type: String, default: "INR" },
      notes: { type: String, trim: true, maxlength: 500 },
    },
    skillCoverageSnapshot: { type: Schema.Types.Mixed, default: {} },
    historicalRiskReferences: { type: [Schema.Types.Mixed], default: [] },
    aiExplanation: { type: String, trim: true, maxlength: 1500 },
    facultyReviews: { type: [facultyReviewSchema], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

projectFeasibilitySchema.index({ project: 1, version: -1 });

export const ProjectFeasibilityAssessment = mongoose.model(
  "ProjectFeasibilityAssessment",
  projectFeasibilitySchema
);
