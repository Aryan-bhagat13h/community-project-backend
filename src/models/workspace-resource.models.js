import mongoose, { Schema } from "mongoose";
import { RESOURCE_TYPES } from "../config/workspace.config.js";

const workspaceResourceSchema = new Schema(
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
      maxlength: 220,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1500,
      default: "",
    },
    resourceType: {
      type: String,
      enum: RESOURCE_TYPES,
      default: "website",
      index: true,
    },
    url: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    normalizedUrl: {
      type: String,
      trim: true,
    },
    doi: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    filePublicId: {
      type: String,
      trim: true,
    },
    fileMimeType: {
      type: String,
      trim: true,
    },
    fileSize: {
      type: Number,
    },
    tags: {
      type: [{ type: String, trim: true, lowercase: true }],
      default: [],
    },
    relatedTask: {
      type: Schema.Types.ObjectId,
      ref: "WorkspaceTask",
    },
    contributor: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  { timestamps: true }
);

workspaceResourceSchema.index({ workspace: 1, resourceType: 1, createdAt: -1 });
workspaceResourceSchema.index({ workspace: 1, tags: 1 });

export const WorkspaceResource = mongoose.model("WorkspaceResource", workspaceResourceSchema);
