import mongoose, { Schema } from "mongoose";

const referenceSchema = new Schema(
  {
    _id: false,
    key: { type: String, trim: true, required: true },
    title: { type: String, trim: true, required: true },
    authors: { type: String, trim: true },
    venue: { type: String, trim: true },
    year: { type: Number },
    doi: { type: String, trim: true },
    verified: { type: Boolean, default: false },
  },
  { _id: false }
);

const researchReportSchema = new Schema(
  {
    study: { type: Schema.Types.ObjectId, ref: "ResearchStudy", required: true, index: true },
    version: { type: Number, required: true, min: 1 },
    reportType: {
      type: String,
      enum: ["research_report", "ieee_manuscript_draft"],
      default: "research_report",
    },
    title: { type: String, trim: true, required: true },
    sections: { type: Schema.Types.Mixed, default: {} },
    latexContent: { type: String, default: "" },
    references: { type: [referenceSchema], default: [] },
    experimentRunIds: [{ type: Schema.Types.ObjectId, ref: "ExperimentRun" }],
    aiInterpretationDraft: { type: Schema.Types.Mixed, default: null },
    incompleteSections: { type: [String], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

researchReportSchema.index({ study: 1, version: -1 });

export const ResearchReport = mongoose.model("ResearchReport", researchReportSchema);
