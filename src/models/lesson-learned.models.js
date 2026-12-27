import mongoose, { Schema } from "mongoose";
import {
  ATTEMPT_REVIEW_STATUSES,
  LESSON_TYPES,
  VISIBILITY_LEVELS,
} from "../config/knowledge-memory.config.js";

const lessonLearnedSchema = new Schema(
  {
    title: {
      type: String,
      trim: true,
      required: true,
      minlength: 5,
      maxlength: 180,
    },
    normalizedTitle: {
      type: String,
      trim: true,
      index: true,
    },
    description: {
      type: String,
      trim: true,
      required: true,
      maxlength: 2500,
    },
    lessonType: {
      type: String,
      enum: LESSON_TYPES,
      default: "failure_lesson",
      index: true,
    },
    problem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      index: true,
    },
    project: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      index: true,
    },
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
    },
    attempts: [
      {
        type: Schema.Types.ObjectId,
        ref: "SolutionAttempt",
      },
    ],
    domain: {
      type: String,
      trim: true,
      index: true,
    },
    technologies: {
      type: [{ type: String, trim: true }],
      default: [],
    },
    skills: {
      type: [{ type: String, trim: true }],
      default: [],
    },
    applicableConditions: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      default: [],
    },
    limitations: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      default: [],
    },
    suggestedImprovements: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      default: [],
    },
    evidenceReferences: {
      type: [Schema.Types.Mixed],
      default: [],
    },
    author: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    reviewStatus: {
      type: String,
      enum: ATTEMPT_REVIEW_STATUSES,
      default: "draft",
      index: true,
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    reviewedAt: {
      type: Date,
    },
    reviewComments: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    visibility: {
      type: String,
      enum: VISIBILITY_LEVELS,
      default: "team",
      index: true,
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  { timestamps: true }
);

lessonLearnedSchema.index({ problem: 1, visibility: 1, reviewStatus: 1 });
lessonLearnedSchema.index({ domain: 1, lessonType: 1, visibility: 1 });
lessonLearnedSchema.index({ technologies: 1 });

export const LessonLearned = mongoose.model("LessonLearned", lessonLearnedSchema);
