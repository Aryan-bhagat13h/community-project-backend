import mongoose, { Schema } from "mongoose";
import { DATASET_TYPES } from "../config/research.config.js";

const researchDatasetSchema = new Schema(
  {
    name: { type: String, trim: true, required: true, maxlength: 180 },
    description: { type: String, trim: true, maxlength: 1500, default: "" },
    version: { type: String, trim: true, default: "1.0" },
    datasetType: { type: String, enum: DATASET_TYPES, default: "synthetic", index: true },
    source: { type: String, trim: true, maxlength: 400 },
    license: { type: String, trim: true, maxlength: 200 },
    anonymized: { type: Boolean, default: true },
    consentStatus: {
      type: String,
      enum: ["not_applicable", "consent_obtained", "pending", "restricted"],
      default: "not_applicable",
    },
    fields: { type: [String], default: [] },
    records: { type: [Schema.Types.Mixed], default: [] },
    recordCount: { type: Number, default: 0, min: 0 },
    contentHash: { type: String, trim: true, index: true },
    qualityReport: { type: Schema.Types.Mixed, default: null },
    preprocessingLog: { type: [String], default: [] },
    limitations: { type: [String], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

export const ResearchDataset = mongoose.model("ResearchDataset", researchDatasetSchema);
