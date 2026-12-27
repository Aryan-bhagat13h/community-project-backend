import mongoose, { Schema } from "mongoose";

const researchHypothesisSchema = new Schema(
  {
    validation: {
      type: Schema.Types.ObjectId,
      ref: "SolutionValidation",
      required: true,
      index: true,
    },
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true, index: true },
    problem: { type: Schema.Types.ObjectId, ref: "Problem" },
    solutionVersion: { type: String, trim: true, default: "1.0" },
    title: { type: String, trim: true, required: true, maxlength: 200 },
    statement: { type: String, trim: true, required: true, maxlength: 1500 },
    researchQuestion: { type: String, trim: true, maxlength: 800 },
    independentVariables: { type: [String], default: [] },
    dependentVariables: { type: [String], default: [] },
    controlledVariables: { type: [String], default: [] },
    expectedOutcome: { type: String, trim: true, maxlength: 1000 },
    testingMethodology: { type: String, trim: true, maxlength: 1500 },
    successThreshold: { type: String, trim: true, required: true, maxlength: 500 },
    definedTiming: {
      type: String,
      enum: ["prospective", "exploratory"],
      default: "prospective",
    },
    version: { type: Number, default: 1, min: 1 },
    versionHistory: [
      {
        _id: false,
        version: { type: Number },
        statement: { type: String },
        successThreshold: { type: String },
        changedBy: { type: Schema.Types.ObjectId, ref: "User" },
        changedAt: { type: Date, default: Date.now },
      },
    ],
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

export const ResearchHypothesis = mongoose.model("ResearchHypothesis", researchHypothesisSchema);
