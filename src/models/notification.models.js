import mongoose, { Schema } from "mongoose";

export const NOTIFICATION_TYPES = [
  "mentorship_request",
  "mentorship_accepted",
  "mentorship_rejected",
  "mentorship_cancelled",
  "proposal_submitted",
  "proposal_resubmitted",
  "proposal_approved",
  "proposal_rejected",
  "proposal_changes_requested",
  "test_report_submitted",
  "test_report_approved",
  "test_report_rejected",
  "test_report_changes_requested",
  "final_report_submitted",
  "final_report_approved",
  "final_report_rejected",
  "final_report_changes_requested",
  "project_progress",
  "general",
];

const notificationSchema = new Schema(
  {
    recipient: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    sender: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    type: {
      type: String,
      enum: NOTIFICATION_TYPES,
      default: "general",
      required: true,
    },
    title: {
      type: String,
      trim: true,
      required: true,
      maxlength: 150,
    },
    message: {
      type: String,
      trim: true,
      required: true,
      maxlength: 1000,
    },
    relatedModel: {
      type: String,
      trim: true,
      maxlength: 60,
    },
    relatedId: {
      type: Schema.Types.ObjectId,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    readAt: {
      type: Date,
    },
    emailSent: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

notificationSchema.index({ recipient: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ recipient: 1, createdAt: -1 });

export const Notification = mongoose.model("Notification", notificationSchema);
