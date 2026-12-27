import mongoose, { Schema } from "mongoose";

const teamFormationProposalSchema = new Schema(
  {
    problem: { type: Schema.Types.ObjectId, ref: "Problem", required: true, index: true },
    project: { type: Schema.Types.ObjectId, ref: "Project", index: true },
    name: { type: String, trim: true, required: true, maxlength: 120 },
    targetTeamSize: { type: Number, min: 2, max: 8, default: 4 },
    candidateUsers: [{ type: Schema.Types.ObjectId, ref: "User" }],
    coverageSummary: { type: Schema.Types.Mixed, default: {} },
    feasibilityPreview: { type: Schema.Types.Mixed, default: {} },
    strengths: { type: [String], default: [] },
    weaknesses: { type: [String], default: [] },
    algorithmVersion: { type: String, trim: true },
    status: {
      type: String,
      enum: ["draft", "preview", "saved", "archived"],
      default: "draft",
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

teamFormationProposalSchema.index({ problem: 1, createdBy: 1, createdAt: -1 });

export const TeamFormationProposal = mongoose.model(
  "TeamFormationProposal",
  teamFormationProposalSchema
);
