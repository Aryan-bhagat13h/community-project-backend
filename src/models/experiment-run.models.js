import mongoose, { Schema } from "mongoose";
import { EXPERIMENT_STATUSES } from "../config/research.config.js";

const experimentRunSchema = new Schema(
  {
    study: { type: Schema.Types.ObjectId, ref: "ResearchStudy", required: true, index: true },
    dataset: { type: Schema.Types.ObjectId, ref: "ResearchDataset", index: true },
    researchQuestionCode: { type: String, trim: true, index: true },
    experimentKey: { type: String, trim: true, index: true },
    algorithmName: { type: String, trim: true, required: true, maxlength: 120 },
    algorithmVersion: { type: String, trim: true, default: "1.0" },
    benchmarkType: {
      type: String,
      enum: [
        "semantic_retrieval",
        "duplicate_detection",
        "recommendation",
        "knowledge_graph",
        "failure_memory",
        "project_continuity",
        "workspace",
        "team_formation",
        "solution_validation",
        "ablation",
        "ai_cost",
        "performance",
      ],
      required: true,
      index: true,
    },
    isBaseline: { type: Boolean, default: false },
    enabledComponents: { type: [String], default: [] },
    disabledComponents: { type: [String], default: [] },
    configuration: { type: Schema.Types.Mixed, default: {} },
    randomSeed: { type: Number, default: 42 },
    metrics: { type: Schema.Types.Mixed, default: {} },
    artifacts: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: EXPERIMENT_STATUSES, default: "queued", index: true },
    startedAt: { type: Date },
    completedAt: { type: Date },
    durationMs: { type: Number, default: 0 },
    runtimeInfo: { type: Schema.Types.Mixed, default: {} },
    warnings: { type: [String], default: [] },
    errorMessage: { type: String, trim: true },
    manifestHash: { type: String, trim: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

export const ExperimentRun = mongoose.model("ExperimentRun", experimentRunSchema);
