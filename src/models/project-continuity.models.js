import mongoose, { Schema } from "mongoose";
import {
  CONTINUITY_STATUSES,
  CONTINUITY_TYPES,
} from "../config/continuity.config.js";

const projectContinuitySchema = new Schema(
  {
    sourceProject: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    sourceProblem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      required: true,
      index: true,
    },
    sourceTeam: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      required: true,
    },
    originalAuthors: [
      {
        type: Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    originalMentor: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    academicYear: {
      type: String,
      trim: true,
      maxlength: 20,
      index: true,
    },
    continuityStatus: {
      type: String,
      enum: CONTINUITY_STATUSES,
      default: "preparing_handover",
      index: true,
    },
    continuityType: {
      type: String,
      enum: CONTINUITY_TYPES,
      default: "unfinished_project",
      index: true,
    },
    handoverPackage: {
      type: Schema.Types.ObjectId,
      ref: "ProjectHandover",
    },
    availableForContinuation: {
      type: Boolean,
      default: false,
      index: true,
    },
    visibility: {
      type: String,
      enum: ["private", "institution", "public"],
      default: "institution",
      index: true,
    },
    continuationRequirements: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      default: [],
    },
    preferredSkills: {
      type: [{ type: String, trim: true }],
      default: [],
    },
    resourceRequirements: {
      type: [{ type: String, trim: true, maxlength: 300 }],
      default: [],
    },
    continuationReason: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    continuationDeadline: {
      type: Date,
    },
    readinessScore: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    approvedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    approvedAt: {
      type: Date,
    },
    activeContinuation: {
      type: Schema.Types.ObjectId,
      ref: "Project",
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    version: {
      type: Number,
      default: 1,
      min: 1,
    },
  },
  { timestamps: true }
);

projectContinuitySchema.index(
  { sourceProject: 1, version: 1 },
  { unique: true }
);
projectContinuitySchema.index({ availableForContinuation: 1, visibility: 1, continuityType: 1 });

export const ProjectContinuity = mongoose.model("ProjectContinuity", projectContinuitySchema);
