import mongoose, { Schema } from "mongoose";

export const MENTORSHIP_STATUSES = [
  "pending",
  "accepted",
  "rejected",
  "cancelled",
  "ended",
];

const mentorshipRequestSchema = new Schema(
  {
    faculty: {
      type: Schema.Types.ObjectId,
      ref: "FacultyProfile",
      required: true,
    },
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      required: true,
    },
    requestedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    status: {
      type: String,
      enum: MENTORSHIP_STATUSES,
      default: "pending",
    },
    message: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    respondedAt: { type: Date },
    endedAt: { type: Date },
  },
  { timestamps: true }
);

mentorshipRequestSchema.index({ faculty: 1, status: 1, createdAt: -1 });
mentorshipRequestSchema.index({ team: 1, status: 1 });
mentorshipRequestSchema.index({ faculty: 1, team: 1 });

export const MentorshipRequest = mongoose.model(
  "MentorshipRequest",
  mentorshipRequestSchema
);
