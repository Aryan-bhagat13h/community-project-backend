import mongoose, { Schema } from "mongoose";
import { MILESTONE_STATUSES } from "../config/workspace.config.js";

const workspaceMilestoneSchema = new Schema(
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
    title: {
      type: String,
      trim: true,
      required: true,
      maxlength: 180,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1200,
      default: "",
    },
    targetDate: {
      type: Date,
    },
    completionStatus: {
      type: String,
      enum: MILESTONE_STATUSES,
      default: "not_started",
      index: true,
    },
    progressPercent: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    responsibleMembers: [{ type: Schema.Types.ObjectId, ref: "User" }],
    supportingEvidence: {
      type: [{ type: String, trim: true, maxlength: 500 }],
      default: [],
    },
    completedAt: {
      type: Date,
    },
    order: {
      type: Number,
      default: 0,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  { timestamps: true }
);

workspaceMilestoneSchema.index({ workspace: 1, order: 1, createdAt: 1 });

export const WorkspaceMilestone = mongoose.model("WorkspaceMilestone", workspaceMilestoneSchema);
