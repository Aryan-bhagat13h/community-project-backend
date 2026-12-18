import mongoose, { Schema } from "mongoose";

const DECISIONS = ["approved", "changes_requested", "rejected"];

const score = {
  type: Number,
  required: [
    function () {
      return this.decision === "approved";
    },
    "All 5 evaluation scores are required when approving a final report",
  ],
  min: 1,
  max: 5,
  validate: {
    validator: (v) => v === undefined || v === null || Number.isInteger(v),
    message: "Scores must be whole numbers from 1 to 5",
  },
};

const textList = (maxItems) => ({
  type: [{ type: String, trim: true, maxlength: 300 }],
  validate: {
    validator: (arr) => arr.length <= maxItems,
    message: `Maximum ${maxItems} items allowed`,
  },
});

export const deriveGrade = (overallScore) => {
  if (overallScore >= 4.5) return "A+";
  if (overallScore >= 4.0) return "A";
  if (overallScore >= 3.5) return "B+";
  if (overallScore >= 3.0) return "B";
  if (overallScore >= 2.0) return "C";
  return "F";
};

const finalReportEvaluationSchema = new Schema(
  {
    finalReport: {
      type: Schema.Types.ObjectId,
      ref: "FinalReport",
      required: true,
    },
    project: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
    },
    evaluator: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    round: {
      type: Number,
      required: true,
      min: 1,
      default: 1,
    },

    decision: {
      type: String,
      enum: DECISIONS,
      required: true,
    },

    completenessScore: score,
    technicalDepthScore: score,
    impactScore: score,
    documentationScore: score,
    presentationScore: score,

    overallScore: { type: Number, min: 1, max: 5 },
    grade: { type: String, enum: ["A+", "A", "B+", "B", "C", "F"] },

    feedback: {
      type: String,
      trim: true,
      maxlength: 2000,
      minlength: 10,
      required: [
        function () {
          return this.decision !== "approved";
        },
        "Feedback is required when requesting changes or rejecting",
      ],
    },

    suggestions: textList(20),
    requiredChanges: {
      ...textList(20),
      validate: [
        {
          validator: (arr) => arr.length <= 20,
          message: "Maximum 20 items allowed",
        },
        {
          validator: function (arr) {
            return this.decision !== "changes_requested" || arr.length > 0;
          },
          message: "List at least one required change when requesting changes",
        },
        {
          validator: function (arr) {
            return this.decision !== "approved" || arr.length === 0;
          },
          message: "An approved evaluation cannot have required changes",
        },
      ],
    },

    evaluatedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true }
);

finalReportEvaluationSchema.pre("validate", function () {
  const parts = [
    this.completenessScore,
    this.technicalDepthScore,
    this.impactScore,
    this.documentationScore,
    this.presentationScore,
  ];
  if (parts.every((n) => typeof n === "number")) {
    const avg = Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100) / 100;
    this.overallScore = avg;
    if (!this.grade) {
      this.grade = deriveGrade(avg);
    }
  }
});

finalReportEvaluationSchema.index({ finalReport: 1, round: 1 }, { unique: true });
finalReportEvaluationSchema.index({ project: 1 });
finalReportEvaluationSchema.index({ evaluator: 1, evaluatedAt: -1 });

export const FinalReportEvaluation = mongoose.model(
  "FinalReportEvaluation",
  finalReportEvaluationSchema
);
