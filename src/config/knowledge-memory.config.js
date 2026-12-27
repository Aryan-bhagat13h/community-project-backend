export const KNOWLEDGE_MEMORY_VERSION = "km-v1.0";

function parseNum(envKey, fallback) {
  const n = Number(process.env[envKey]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export const OUTCOME_STATUSES = [
  "planned",
  "in_progress",
  "successful",
  "partially_successful",
  "failed",
  "inconclusive",
];

export const ATTEMPT_REVIEW_STATUSES = [
  "draft",
  "submitted",
  "under_review",
  "reviewed",
  "rejected",
];

export const VISIBILITY_LEVELS = [
  "private",
  "team",
  "institution",
  "public",
];

export const FAILURE_CATEGORIES = [
  "technical_limitation",
  "hardware_limitation",
  "software_limitation",
  "algorithm_limitation",
  "data_limitation",
  "insufficient_resources",
  "financial_limitation",
  "environmental_limitation",
  "methodological_limitation",
  "integration_failure",
  "performance_limitation",
  "scalability_limitation",
  "usability_limitation",
  "external_dependency",
  "regulatory_limitation",
  "other",
];

export const FAILURE_IMPACT_LEVELS = ["low", "moderate", "high", "critical"];

export const LESSON_TYPES = [
  "failure_lesson",
  "successful_practice",
  "technical_limitation",
  "environmental_limitation",
  "resource_constraint",
  "improvement_opportunity",
  "reusable_methodology",
];

export const EVIDENCE_QUALITY_LABELS = [
  "self_reported",
  "evidence_attached",
  "reviewed",
  "independently_reproduced",
  "insufficient_evidence",
];

export const WARNING_LEVELS = [
  "informational",
  "relevant_limitation",
  "strong_evidence_of_limitation",
];

export function getFailureRelevanceWeights(ablation = "default") {
  const base = {
    problemSemantic: parseNum("KM_WEIGHT_PROBLEM_SEMANTIC", 0.3),
    technology: parseNum("KM_WEIGHT_TECHNOLOGY", 0.2),
    condition: parseNum("KM_WEIGHT_CONDITION", 0.2),
    methodology: parseNum("KM_WEIGHT_METHODOLOGY", 0.15),
    domain: parseNum("KM_WEIGHT_DOMAIN", 0.1),
    evidenceQuality: parseNum("KM_WEIGHT_EVIDENCE", 0.05),
  };
  if (ablation === "no_conditions") return { ...base, condition: 0 };
  if (ablation === "no_semantic") return { ...base, problemSemantic: 0 };
  if (ablation === "no_evidence") return { ...base, evidenceQuality: 0 };
  if (ablation === "no_technology") return { ...base, technology: 0 };
  return base;
}

export const KNOWLEDGE_MEMORY_LIMITS = {
  candidatePoolLimit: Math.min(Math.max(parseNum("KM_CANDIDATE_LIMIT", 80), 10), 200),
  minRelevanceThreshold: Math.min(Math.max(parseNum("KM_MIN_RELEVANCE", 0.3), 0.1), 0.9),
  strongWarningThreshold: Math.min(Math.max(parseNum("KM_STRONG_WARNING_THRESHOLD", 0.7), 0.5), 0.95),
  relevantWarningThreshold: Math.min(Math.max(parseNum("KM_RELEVANT_WARNING_THRESHOLD", 0.5), 0.3), 0.85),
  cacheTtlMs: parseNum("KM_CACHE_TTL_MS", 10 * 60 * 1000),
  aiCacheTtlMs: parseNum("KM_AI_CACHE_TTL_MS", 24 * 60 * 60 * 1000),
};
