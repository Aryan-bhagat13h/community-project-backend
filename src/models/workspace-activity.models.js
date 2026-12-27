import mongoose, { Schema } from "mongoose";
import { WORKSPACE_ACTIVITY_TYPES } from "../config/workspace.config.js";

const workspaceActivitySchema = new Schema(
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
      index: true,
    },
    actor: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    actionType: {
      type: String,
      enum: WORKSPACE_ACTIVITY_TYPES,
      required: true,
      index: true,
    },
    summary: {
      type: String,
      trim: true,
      required: true,
      maxlength: 400,
    },
    relatedModel: {
      type: String,
      trim: true,
      maxlength: 60,
    },
    relatedId: {
      type: Schema.Types.ObjectId,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  { timestamps: true }
);

workspaceActivitySchema.index({ workspace: 1, createdAt: -1 });

export const WorkspaceActivity = mongoose.model("WorkspaceActivity", workspaceActivitySchema);
