export const WORKSPACE_VERSION = "ws-v1.0";

export const TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "under_review",
  "completed",
];

export const TASK_PRIORITIES = ["low", "medium", "high", "critical"];

export const RESOURCE_TYPES = [
  "research_paper",
  "doi",
  "website",
  "documentation",
  "dataset",
  "image",
  "pdf",
  "observation",
  "implementation",
  "previous_solution",
];

export const SOLUTION_STATUSES = [
  "proposed",
  "under_discussion",
  "accepted",
  "requires_revision",
  "rejected",
  "implemented",
];

export const MILESTONE_STATUSES = [
  "not_started",
  "in_progress",
  "under_review",
  "completed",
];

export const MESSAGE_TYPES = ["text", "system", "link", "attachment"];

export const WORKSPACE_ACTIVITY_TYPES = [
  "workspace_created",
  "member_joined",
  "task_created",
  "task_assigned",
  "task_status_changed",
  "task_reviewed",
  "resource_added",
  "solution_proposed",
  "solution_reviewed",
  "solution_failure_recorded",
  "mentor_feedback_submitted",
  "milestone_created",
  "milestone_completed",
  "message_pinned",
  "summary_generated",
];

export const MESSAGE_RATE_LIMIT = {
  maxPerMinute: 25,
  maxLength: 3000,
};

export const SUMMARY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
export const SUMMARY_DAILY_LIMIT_PER_WORKSPACE = 10;
