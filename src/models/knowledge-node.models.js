import mongoose, { Schema } from "mongoose";
import { NODE_TYPES } from "../config/knowledge-graph.config.js";

const knowledgeNodeSchema = new Schema(
  {
    nodeKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    nodeType: {
      type: String,
      enum: NODE_TYPES,
      required: true,
      index: true,
    },
    entityId: {
      type: Schema.Types.ObjectId,
      index: true,
    },
    entityModel: {
      type: String,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
      index: true,
    },
    contentHash: {
      type: String,
      trim: true,
    },
  },
  { timestamps: true }
);

knowledgeNodeSchema.index({ nodeType: 1, status: 1, normalizedName: 1 });

export const KnowledgeNode = mongoose.model("KnowledgeNode", knowledgeNodeSchema);
