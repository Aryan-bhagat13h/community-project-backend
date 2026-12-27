export const RESEARCH_FRAMEWORK_VERSION = "res-v1.0";

export const STUDY_STATUSES = [
  "draft",
  "protocol_defined",
  "dataset_prepared",
  "ready_for_experiment",
  "running",
  "completed",
  "under_review",
  "archived",
];

export const DATASET_TYPES = [
  "real_world",
  "anonymized_platform",
  "public_research",
  "synthetic",
];

export const EXPERIMENT_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
];

export const RESEARCH_AI_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_RESEARCH_QUESTIONS = [
  { code: "RQ1", title: "Semantic Problem Discovery", primaryMetric: "nDCG@5" },
  { code: "RQ2", title: "Multi-Factor Recommendation", primaryMetric: "Precision@5" },
  { code: "RQ3", title: "Failure-Aware Knowledge Memory", primaryMetric: "repeatedFailureRate" },
  { code: "RQ4", title: "Structured Project Continuity", primaryMetric: "handoverReadiness" },
  { code: "RQ5", title: "Complementary Team Formation", primaryMetric: "criticalSkillCoverage" },
  { code: "RQ6", title: "Evidence-Based Validation", primaryMetric: "requirementTraceability" },
  { code: "RQ7", title: "Integrated Platform Workflow", primaryMetric: "taskCompletionRate" },
];
