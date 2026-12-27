import mongoose, { Schema } from "mongoose";
import {
  GENERATION_METHODS,
  GRAPH_ALGORITHM_VERSION,
  RELATIONSHIP_TYPES,
  VALIDATION_STATUSES,
} from "../config/knowledge-graph.config.js";

const knowledgeEdgeSchema = new Schema(
  {
    sourceNode: {
      type: Schema.Types.ObjectId,
      ref: "KnowledgeNode",
      required: true,
      index: true,
    },
    targetNode: {
      type: Schema.Types.ObjectId,
      ref: "KnowledgeNode",
      required: true,
      index: true,
    },
    relationshipType: {
      type: String,
      enum: RELATIONSHIP_TYPES,
      required: true,
      index: true,
    },
    relationshipScope: {
      type: String,
      enum: ["intra_domain", "cross_domain", "interdisciplinary", "attribute"],
      default: "attribute",
      index: true,
    },
    strength: {
      type: Number,
      required: true,
      min: 0,
      max: 1,
    },
    confidence: {
      type: Number,
      min: 0,
      max: 1,
      default: 0.7,
    },
    factorContributions: {
      semantic: { type: Number, default: null },
      skills: { type: Number, default: null },
      technologies: { type: Number, default: null },
      domain: { type: Number, default: null },
      category: { type: Number, default: null },
    },
    evidence: {
      type: [String],
      default: [],
    },
    explanation: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    generationMethod: {
      type: String,
      enum: GENERATION_METHODS,
      required: true,
      default: "metadata",
    },
    validationStatus: {
      type: String,
      enum: VALIDATION_STATUSES,
      required: true,
      default: "automatically_generated",
      index: true,
    },
    algorithmVersion: {
      type: String,
      default: GRAPH_ALGORITHM_VERSION,
      trim: true,
    },
    contentHash: {
      type: String,
      trim: true,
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
      maxlength: 500,
    },
    previousState: {
      type: Schema.Types.Mixed,
    },
  },
  { timestamps: true }
);

knowledgeEdgeSchema.index(
  { sourceNode: 1, targetNode: 1, relationshipType: 1 },
  { unique: true }
);
knowledgeEdgeSchema.index({ sourceNode: 1, validationStatus: 1, strength: -1 });
knowledgeEdgeSchema.index({ targetNode: 1, validationStatus: 1, strength: -1 });
knowledgeEdgeSchema.index({ relationshipType: 1, validationStatus: 1, strength: -1 });

export const KnowledgeEdge = mongoose.model("KnowledgeEdge", knowledgeEdgeSchema);
