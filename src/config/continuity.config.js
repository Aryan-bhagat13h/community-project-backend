export const CONTINUITY_ALGORITHM_VERSION = "cont-v1.0";

export const CONTINUITY_STATUSES = [
  "not_available",
  "preparing_handover",
  "awaiting_review",
  "available_for_continuation",
  "continuation_requested",
  "continuation_approved",
  "continuation_active",
  "continuation_completed",
  "archived",
];

export const CONTINUITY_TYPES = [
  "unfinished_project",
  "partially_completed_project",
  "failed_experiment_recovery",
  "feature_extension",
  "performance_improvement",
  "research_extension",
  "deployment_improvement",
  "replication_and_verification",
];

export const HANDOVER_REVIEW_STATUSES = [
  "draft",
  "submitted",
  "changes_requested",
  "approved",
  "rejected",
];

export const CONTINUATION_REQUEST_STATUSES = [
  "draft",
  "submitted",
  "under_review",
  "changes_requested",
  "approved",
  "rejected",
  "withdrawn",
];

export const TASK_PRIORITIES = ["low", "medium", "high", "critical"];
export const TASK_STATUSES = ["suggested", "pending", "in_progress", "completed", "rejected"];

export const READINESS_WEIGHTS = {
  documentation: 0.25,
  technicalHandover: 0.25,
  experimentalKnowledge: 0.25,
  remainingWorkClarity: 0.25,
};

export const MAX_LINEAGE_DEPTH = 10;
