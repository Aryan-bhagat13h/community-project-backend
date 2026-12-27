import mongoose, { Schema } from "mongoose";
import { MESSAGE_TYPES } from "../config/workspace.config.js";

const attachmentSchema = new Schema(
  {
    _id: false,
    name: { type: String, trim: true, maxlength: 200 },
    url: { type: String, trim: true, required: true },
    publicId: { type: String, trim: true },
    mimeType: { type: String, trim: true },
    size: { type: Number },
  },
  { _id: false }
);

const workspaceMessageSchema = new Schema(
  {
    workspace: {
      type: Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    sender: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    content: {
      type: String,
      trim: true,
      maxlength: 3000,
      default: "",
    },
    messageType: {
      type: String,
      enum: MESSAGE_TYPES,
      default: "text",
    },
    replyTo: {
      type: Schema.Types.ObjectId,
      ref: "WorkspaceMessage",
    },
    links: {
      type: [{ type: String, trim: true, maxlength: 500 }],
      default: [],
    },
    attachments: {
      type: [attachmentSchema],
      default: [],
    },
    mentions: [{ type: Schema.Types.ObjectId, ref: "User" }],
    isPinned: {
      type: Boolean,
      default: false,
      index: true,
    },
    pinnedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    isEdited: {
      type: Boolean,
      default: false,
    },
    editedAt: {
      type: Date,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

workspaceMessageSchema.index({ workspace: 1, createdAt: -1 });
workspaceMessageSchema.index({ workspace: 1, isPinned: 1, createdAt: -1 });

export const WorkspaceMessage = mongoose.model("WorkspaceMessage", workspaceMessageSchema);
