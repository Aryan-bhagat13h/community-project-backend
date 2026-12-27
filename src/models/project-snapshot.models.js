import mongoose, { Schema } from "mongoose";

const projectSnapshotSchema = new Schema(
  {
    project: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    version: {
      type: Number,
      required: true,
      min: 1,
    },
    reason: {
      type: String,
      trim: true,
      default: "manual_snapshot",
      maxlength: 200,
    },
    projectStatus: {
      type: String,
      trim: true,
    },
    technologies: { type: [String], default: [] },
    completedModules: { type: [String], default: [] },
    pendingModules: { type: [String], default: [] },
    knownLimitations: { type: [String], default: [] },
    progressSummary: { type: String, trim: true, maxlength: 1000 },
    attemptReferences: [{ type: Schema.Types.ObjectId, ref: "SolutionAttempt" }],
    testReportReferences: [{ type: Schema.Types.ObjectId, ref: "TestReport" }],
    lessonReferences: [{ type: Schema.Types.ObjectId, ref: "LessonLearned" }],
    documentationReferences: { type: [String], default: [] },
    immutable: {
      type: Boolean,
      default: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
  },
  { timestamps: true }
);

projectSnapshotSchema.index({ project: 1, version: -1 });

export const ProjectSnapshot = mongoose.model("ProjectSnapshot", projectSnapshotSchema);
