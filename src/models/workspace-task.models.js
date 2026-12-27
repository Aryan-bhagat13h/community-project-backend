import mongoose, { Schema } from "mongoose";
import { TASK_PRIORITIES, TASK_STATUSES } from "../config/workspace.config.js";

const taskCommentSchema = new Schema(
  {
    author: { type: Schema.Types.ObjectId, ref: "User", required: true },
    body: { type: String, trim: true, required: true, maxlength: 1000 },
    isMentorFeedback: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const statusHistorySchema = new Schema(
  {
    _id: false,
    from: { type: String, enum: TASK_STATUSES },
    to: { type: String, enum: TASK_STATUSES, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    note: { type: String, trim: true, maxlength: 300 },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const evidenceItemSchema = new Schema(
  {
    _id: false,
    label: { type: String, trim: true, maxlength: 160 },
    url: { type: String, trim: true, required: true },
    publicId: { type: String, trim: true },
    submittedBy: { type: Schema.Types.ObjectId, ref: "User" },
    submittedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const workspaceTaskSchema = new Schema(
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
      maxlength: 200,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 2000,
      default: "",
    },
    assignee: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    priority: {
      type: String,
      enum: TASK_PRIORITIES,
      default: "medium",
      index: true,
    },
    status: {
      type: String,
      enum: TASK_STATUSES,
      default: "backlog",
      index: true,
    },
    dueDate: {
      type: Date,
    },
    milestone: {
      type: Schema.Types.ObjectId,
      ref: "WorkspaceMilestone",
      index: true,
    },
    supportingResources: [{ type: Schema.Types.ObjectId, ref: "WorkspaceResource" }],
    evidence: {
      type: [evidenceItemSchema],
      default: [],
    },
    comments: {
      type: [taskCommentSchema],
      default: [],
    },
    statusHistory: {
      type: [statusHistorySchema],
      default: [],
    },
    completedAt: {
      type: Date,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  { timestamps: true }
);

workspaceTaskSchema.index({ workspace: 1, status: 1, priority: 1 });

export const WorkspaceTask = mongoose.model("WorkspaceTask", workspaceTaskSchema);
