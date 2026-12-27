import mongoose, { Schema } from "mongoose";
import { COMPLEXITY_LEVELS, PROFICIENCY_LEVELS } from "../config/team-feasibility.config.js";

const requiredSkillSchema = new Schema(
  {
    _id: false,
    name: { type: String, trim: true, required: true, maxlength: 100 },
    minLevel: { type: String, enum: PROFICIENCY_LEVELS, default: "intermediate" },
    importance: { type: String, enum: ["critical", "important", "optional"], default: "important" },
    source: { type: String, enum: ["manual", "ai_suggested", "faculty_reviewed"], default: "manual" },
  },
  { _id: false }
);

const problemRequirementSchema = new Schema(
  {
    problem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      required: true,
      unique: true,
      index: true,
    },
    requiredSkills: { type: [requiredSkillSchema], default: [] },
    domainKnowledge: { type: [String], default: [] },
    researchCapabilities: { type: [String], default: [] },
    toolsAndTechnologies: { type: [String], default: [] },
    requiredEquipment: { type: [String], default: [] },
    requiredDatasets: { type: [String], default: [] },
    estimatedDurationWeeks: { type: Number, min: 1, max: 156 },
    estimatedResourceNotes: { type: String, trim: true, maxlength: 1500 },
    interdisciplinaryFields: { type: [String], default: [] },
    expectedDeliverables: { type: [String], default: [] },
    complexity: { type: String, enum: COMPLEXITY_LEVELS, default: "medium" },
    externalDependencies: { type: [String], default: [] },
    testingRequirements: { type: [String], default: [] },
    reviewStatus: {
      type: String,
      enum: ["draft", "ai_suggested", "reviewed", "approved"],
      default: "draft",
      index: true,
    },
    sourceContentHash: { type: String, trim: true },
    aiExtractionMeta: {
      model: { type: String, trim: true },
      extractedAt: { type: Date },
      disclaimer: { type: String, trim: true },
    },
    reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    version: { type: Number, default: 1, min: 1 },
  },
  { timestamps: true }
);

export const ProblemRequirement = mongoose.model("ProblemRequirement", problemRequirementSchema);
