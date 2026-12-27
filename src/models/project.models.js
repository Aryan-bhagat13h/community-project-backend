import mongoose, { Schema } from "mongoose";

export const PROJECT_STATUSES = [
  "planning",
  "proposal_submitted",
  "proposal_approved",
  "in_progress",
  "prototype_submitted",
  "prototype_approved",
  "testing",
  "testing_approved",
  "final_report_submitted",
  "completed",
  "on_hold",
  "cancelled",
];

const projectSchema = new Schema(
  {
    projectName: {
      type: String,
      trim: true,
      required: true,
      minlength: 3,
      maxlength: 100,
    },
    projectDescription: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    objective: {
      type: String,
      trim: true,
      required: true,
    },
    expectedSolution: {
      type: String,
      trim: true,
      required: true,
    },
    technologies: {
      type: [{ type: String, trim: true }],
      validate: {
        validator: (arr) => arr.length > 0,
        message: "At least one technology is required",
      },
    },
    estimatedDuration: {
      type: Number, // in weeks
      min: 1,
    },
    problem: {
      type: Schema.Types.ObjectId,
      ref: "Problem",
      required: true,
    },
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      required: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: {
      type: String,
      enum: PROJECT_STATUSES,
      default: "planning",
    },
    completedAt: {
      type: Date,
    },
    // Stage 6 Project Lineage (additive, optional)
    parentProject: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      index: true,
    },
    rootProject: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      index: true,
    },
    continuationRequest: {
      type: Schema.Types.ObjectId,
      ref: "ContinuationRequest",
    },
    inheritedHandover: {
      type: Schema.Types.ObjectId,
      ref: "ProjectHandover",
    },
    lineageDepth: {
      type: Number,
      default: 0,
      min: 0,
    },
    academicYear: {
      type: String,
      trim: true,
      maxlength: 20,
    },
    lifecycleHistory: [
      {
        _id: false,
        status: {
          type: String,
          enum: PROJECT_STATUSES,
          required: true,
        },
        at: { type: Date, default: Date.now },
        by: { type: Schema.Types.ObjectId, ref: "User" },
        note: { type: String, trim: true, maxlength: 500 },
      },
    ],
  },
  { timestamps: true }
);

projectSchema.pre("save", function () {
  if (this.isNew && (!this.lifecycleHistory || this.lifecycleHistory.length === 0)) {
    this.lifecycleHistory = [
      {
        status: this.status || "planning",
        by: this.createdBy,
        note: "Project created",
      },
    ];
  }
});

projectSchema.index({ team: 1 });
projectSchema.index({ problem: 1 });
projectSchema.index({ team: 1, problem: 1 }, { unique: true });
projectSchema.index({ status: 1 });
projectSchema.index({ status: 1, createdAt: -1 });
projectSchema.index({ createdBy: 1, createdAt: -1 });
projectSchema.index({ problem: 1, status: 1 });

export const Project = mongoose.model("Project", projectSchema);
