import { Project, PROJECT_STATUSES } from "../models/project.models.js";
import { ApiError } from "./api-error.js";

export const VALID_LIFECYCLE_TRANSITIONS = {
  planning: new Set([
    "planning",
    "proposal_submitted",
    "proposal_approved",
    "in_progress",
    "prototype_submitted",
    "testing",
    "final_report_submitted",
    "on_hold",
    "cancelled",
  ]),
  proposal_submitted: new Set([
    "proposal_submitted",
    "planning",
    "proposal_approved",
    "in_progress",
    "on_hold",
    "cancelled",
  ]),
  proposal_approved: new Set([
    "proposal_approved",
    "in_progress",
    "prototype_submitted",
    "testing",
    "final_report_submitted",
    "on_hold",
    "cancelled",
  ]),
  in_progress: new Set([
    "in_progress",
    "prototype_submitted",
    "testing",
    "final_report_submitted",
    "on_hold",
    "cancelled",
  ]),
  prototype_submitted: new Set([
    "prototype_submitted",
    "in_progress",
    "prototype_approved",
    "testing",
    "on_hold",
    "cancelled",
  ]),
  prototype_approved: new Set([
    "prototype_approved",
    "in_progress",
    "testing",
    "final_report_submitted",
    "on_hold",
    "cancelled",
  ]),
  testing: new Set([
    "testing",
    "in_progress",
    "prototype_submitted",
    "testing_approved",
    "final_report_submitted",
    "on_hold",
    "cancelled",
  ]),
  testing_approved: new Set([
    "testing_approved",
    "testing",
    "final_report_submitted",
    "completed",
    "on_hold",
    "cancelled",
  ]),
  final_report_submitted: new Set([
    "final_report_submitted",
    "testing_approved",
    "in_progress",
    "completed",
    "on_hold",
    "cancelled",
  ]),
  on_hold: new Set([
    "planning",
    "proposal_submitted",
    "proposal_approved",
    "in_progress",
    "prototype_submitted",
    "prototype_approved",
    "testing",
    "testing_approved",
    "final_report_submitted",
    "on_hold",
    "cancelled",
  ]),
  completed: new Set(["completed"]),
  cancelled: new Set(["cancelled"]),
};

export function isValidLifecycleTransition(fromStatus, toStatus) {
  if (!PROJECT_STATUSES.includes(toStatus)) return false;
  if (!fromStatus || !VALID_LIFECYCLE_TRANSITIONS[fromStatus]) return true;
  return VALID_LIFECYCLE_TRANSITIONS[fromStatus].has(toStatus);
}

export const updateProjectLifecycle = async (
  projectId,
  status,
  userId,
  note,
  { force = false } = {}
) => {
  if (!projectId || !PROJECT_STATUSES.includes(status)) return null;

  const existing = await Project.findById(projectId).select("status").lean();
  if (!existing) return null;

  if (!force && !isValidLifecycleTransition(existing.status, status)) {
    throw new ApiError(
      409,
      `Invalid project lifecycle transition from "${existing.status}" to "${status}"`
    );
  }

  const set = { status };
  const update = {
    $set: set,
    $push: {
      lifecycleHistory: {
        status,
        at: new Date(),
        ...(userId ? { by: userId } : {}),
        ...(note ? { note: String(note).trim().slice(0, 500) } : {}),
      },
    },
  };

  if (status === "completed") {
    set.completedAt = new Date();
  }

  return Project.findByIdAndUpdate(projectId, update, { new: true }).select(
    "projectName status completedAt lifecycleHistory"
  );
};
