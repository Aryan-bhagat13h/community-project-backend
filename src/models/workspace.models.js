import mongoose, { Schema } from "mongoose";

const readCursorSchema = new Schema(
  {
    _id: false,
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    lastReadAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const workspaceSchema = new Schema(
  {
    project: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      unique: true,
      index: true,
    },
    problem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      index: true,
    },
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      index: true,
    },
    title: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1500,
    },
    visibility: {
      type: String,
      enum: ["private", "institution"],
      default: "private",
    },
    status: {
      type: String,
      enum: ["active", "archived"],
      default: "active",
      index: true,
    },
    readCursors: {
      type: [readCursorSchema],
      default: [],
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    lastActivityAt: {
      type: Date,
      default: Date.now,
    },
    lastMessageAt: {
      type: Date,
    },
  },
  { timestamps: true }
);

export const Workspace = mongoose.model("Workspace", workspaceSchema);
