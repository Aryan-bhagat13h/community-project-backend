import mongoose, { Schema } from "mongoose";

const workspaceSummarySchema = new Schema(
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
    },
    summaryData: {
      type: Schema.Types.Mixed,
      required: true,
    },
    sourceHash: {
      type: String,
      required: true,
      index: true,
    },
    lastMessageAt: {
      type: Date,
    },
    model: {
      type: String,
      trim: true,
    },
    generatedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

workspaceSummarySchema.index({ workspace: 1, createdAt: -1 });

export const WorkspaceSummary = mongoose.model("WorkspaceSummary", workspaceSummarySchema);
