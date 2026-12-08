import mongoose, { Schema } from "mongoose";

const urlRegex = /^https?:\/\/\S+$/i;
const isDraft = (doc) => doc.reviewStatus === "draft";

const requiredOnSubmit = (name) => [
  function () {
    return !isDraft(this);
  },
  `${name} is required before submitting`,
];

const maxItems = (n) => ({
  validator: (arr) => arr.length <= n,
  message: `Maximum ${n} items allowed`,
});

const documentSchema = new Schema({
  url: {
    type: String,
    required: true,
  },
  publicId: {
    type: String,
  },
  resourceType: {
    type: String,
    default: "raw",
  },
  name: {
    type: String,
    trim: true,
    maxlength: 150,
  },
  category: {
    type: String,
    enum: [
      "final_report_pdf",
      "presentation",
      "user_manual",
      "source_archive",
      "certificate",
      "other",
    ],
    default: "final_report_pdf",
  },
  uploadedBy: {
    type: Schema.Types.ObjectId,
    ref: "User",
  },
  uploadedAt: {
    type: Date,
    default: Date.now,
  },
});

const finalReportSchema = new Schema(
  {
    project: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
    },
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      required: true,
    },
    submittedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    approvedTestReport: {
      type: Schema.Types.ObjectId,
      ref: "TestReport",
    },

    title: {
      type: String,
      trim: true,
      required: true,
      minlength: 3,
      maxlength: 150,
    },
    executiveSummary: {
      type: String,
      trim: true,
      minlength: 20,
      maxlength: 3000,
      required: requiredOnSubmit("Executive summary"),
    },
    objectivesAchieved: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      validate: [
        maxItems(30),
        {
          validator: function (arr) {
            return isDraft(this) || (Array.isArray(arr) && arr.length > 0);
          },
          message: "At least one achieved objective is required before submitting",
        },
      ],
    },
    methodology: {
      type: String,
      trim: true,
      minlength: 10,
      maxlength: 3000,
      required: requiredOnSubmit("Methodology"),
    },
    keyFindings: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      validate: maxItems(30),
    },
    impactAnalysis: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    challengesFaced: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      validate: maxItems(30),
    },
    futureScope: {
      type: [{ type: String, trim: true, maxlength: 400 }],
      validate: maxItems(30),
    },
    conclusion: {
      type: String,
      trim: true,
      minlength: 10,
      maxlength: 2000,
      required: requiredOnSubmit("Conclusion"),
    },

    repositoryUrl: {
      type: String,
      trim: true,
      match: [urlRegex, "Invalid repository URL"],
    },
    demoUrl: {
      type: String,
      trim: true,
      match: [urlRegex, "Invalid demo URL"],
    },

    documents: {
      type: [documentSchema],
      validate: [
        maxItems(10),
        {
          validator: function (arr) {
            return isDraft(this) || (Array.isArray(arr) && arr.length > 0);
          },
          message: "At least one uploaded document is required before submitting",
        },
      ],
    },

    reviewStatus: {
      type: String,
      enum: ["draft", "submitted", "under_review", "changes_requested", "approved", "rejected"],
      default: "draft",
    },
    evaluator: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    evaluationFeedback: {
      type: String,
      trim: true,
      maxlength: 2000,
      required: [
        function () {
          return ["changes_requested", "rejected"].includes(this.reviewStatus);
        },
        "Evaluation feedback is required when requesting changes or rejecting",
      ],
    },
    finalScore: {
      type: Number,
      min: 1,
      max: 5,
    },
    finalGrade: {
      type: String,
      enum: ["A+", "A", "B+", "B", "C", "F"],
    },
    submittedAt: { type: Date },
    evaluatedAt: { type: Date },

    statusHistory: [
      {
        _id: false,
        status: {
          type: String,
          enum: ["draft", "submitted", "under_review", "changes_requested", "approved", "rejected"],
        },
        at: { type: Date, default: Date.now },
        by: { type: Schema.Types.ObjectId, ref: "User" },
        note: { type: String, trim: true, maxlength: 2000 },
      },
    ],

    isDeleted: {
      type: Boolean,
      default: false,
    },
    deleteReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    deletedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    deletedAt: {
      type: Date,
    },
  },
  { timestamps: true }
);

finalReportSchema.pre("save", function () {
  if (!this.isModified("reviewStatus")) return;

  if (this.reviewStatus === "submitted") {
    this.submittedAt = new Date();
  }
  if (["approved", "rejected", "changes_requested"].includes(this.reviewStatus)) {
    this.evaluatedAt = new Date();
  }
});

finalReportSchema.index({ project: 1, createdAt: -1 });
finalReportSchema.index({ team: 1 });
finalReportSchema.index({ evaluator: 1, reviewStatus: 1 });

export const FinalReport = mongoose.model("FinalReport", finalReportSchema);
