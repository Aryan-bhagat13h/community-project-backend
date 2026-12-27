import mongoose, { Schema } from "mongoose";

const joinRequestSchema = new Schema(
  {
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      required: true,
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    type: {
      type: String,
      enum: ["join_request", "invitation"],
      default: "join_request",
    },
    invitedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    message: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    status: {
      type: String,
      enum: ["pending", "accepted", "rejected"],
      default: "pending",
    },
    respondedAt: {
      type: Date,
    },
  },
  { timestamps: true }
);

joinRequestSchema.index(
  { team: 1, user: 1, type: 1 },
  { unique: true, partialFilterExpression: { status: "pending" } }
);

joinRequestSchema.index({ team: 1, type: 1, status: 1, createdAt: -1 });
joinRequestSchema.index({ user: 1, type: 1, status: 1, createdAt: -1 });

export const JoinRequest = mongoose.model("JoinRequest", joinRequestSchema);
