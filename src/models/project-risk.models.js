import mongoose, { Schema } from "mongoose";
import { RISK_CATEGORIES } from "../config/team-feasibility.config.js";

const projectRiskSchema = new Schema(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    problem: { type: Schema.Types.ObjectId, ref: "Problem", index: true },
    title: { type: String, trim: true, required: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 1500, default: "" },
    category: { type: String, enum: RISK_CATEGORIES, default: "technical", index: true },
    probability: { type: String, enum: ["low", "medium", "high"], default: "medium" },
    impact: { type: String, enum: ["low", "medium", "high"], default: "medium" },
    riskLevel: {
      type: String,
      enum: ["low", "medium", "high", "critical"],
      default: "medium",
      index: true,
    },
    supportingEvidence: { type: String, trim: true, maxlength: 1000 },
    suggestedMitigation: { type: String, trim: true, maxlength: 1500 },
    responsibleMember: { type: Schema.Types.ObjectId, ref: "User" },
    reviewStatus: {
      type: String,
      enum: ["open", "mitigating", "resolved", "accepted", "dismissed"],
      default: "open",
      index: true,
    },
    source: {
      type: String,
      enum: ["manual", "ai_suggested", "historical_memory", "faculty_added"],
      default: "manual",
    },
    linkedSolutionAttempt: { type: Schema.Types.ObjectId, ref: "SolutionAttempt" },
    linkedWorkspaceTask: { type: Schema.Types.ObjectId, ref: "WorkspaceTask" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

projectRiskSchema.index({ project: 1, riskLevel: 1, reviewStatus: 1 });

export const ProjectRisk = mongoose.model("ProjectRisk", projectRiskSchema);
