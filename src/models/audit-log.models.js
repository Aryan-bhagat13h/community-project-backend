import mongoose, { Schema } from "mongoose";

export const PLATFORM_AUDIT_ACTIONS = [
  "problem_verified",
  "problem_rejected",
  "problem_status_updated",
  "problem_severity_updated",
  "problem_duplicate_reviewed",
  "faculty_verified",
  "faculty_rejected",
  "faculty_status_updated",
  "reporter_verified",
  "reporter_rejected",
  "reporter_status_updated",
  "user_activated",
  "user_deactivated",
  "admin_created",
  "admin_type_changed",
  "project_status_updated",
  "test_reviewer_assigned",
  "test_reviewer_reassigned",
  "prototype_reviewer_assigned",
  "prototype_reviewer_reassigned",
  "prototype_flagged",
  "prototype_unflagged",
  "prototype_removed",
  "prototype_restored",
];

const auditLogSchema = new Schema(
  {
    actor: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    action: {
      type: String,
      enum: PLATFORM_AUDIT_ACTIONS,
      required: true,
    },
    targetModel: {
      type: String,
      trim: true,
      required: true,
      maxlength: 60,
    },
    targetId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    summary: {
      type: String,
      trim: true,
      required: true,
      maxlength: 500,
    },
    details: {
      type: Schema.Types.Mixed,
    },
    ip: {
      type: String,
      trim: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const immutable = function () {
  throw new Error("Audit log entries are immutable");
};

auditLogSchema.pre(
  ["updateOne", "updateMany", "findOneAndUpdate", "findOneAndDelete", "deleteOne", "deleteMany"],
  immutable
);
auditLogSchema.pre("save", function () {
  if (!this.isNew) immutable();
});

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ actor: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ targetModel: 1, targetId: 1, createdAt: -1 });

export const AuditLog = mongoose.model("AuditLog", auditLogSchema);
