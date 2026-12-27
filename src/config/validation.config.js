export const VALIDATION_ALGORITHM_VERSION = "val-v1.0";

export const VALIDATION_STATUSES = [
  "draft",
  "hypothesis_defined",
  "validation_plan_submitted",
  "experiment_in_progress",
  "evidence_submitted",
  "under_review",
  "revision_required",
  "validated",
  "inconclusive",
  "rejected",
  "archived",
];

export const EXPERIMENT_TYPES = [
  "simulation",
  "lab_experiment",
  "prototype_testing",
  "field_testing",
  "dataset_evaluation",
  "comparative_study",
  "user_evaluation",
  "case_study",
  "mathematical_verification",
];

export const CLAIM_STATUSES = [
  "unsupported",
  "partially_supported",
  "supported",
  "contradicted",
  "expert_verified",
  "inconclusive",
];

export const REQUIREMENT_ALIGNMENT_STATUSES = [
  "not_addressed",
  "partially_addressed",
  "addressed_unverified",
  "supported_by_evidence",
  "verified_by_reviewer",
];

export const REPRODUCIBILITY_STATUSES = [
  "not_assessed",
  "documentation_incomplete",
  "ready_for_reproduction",
  "reproduction_attempted",
  "partially_reproduced",
  "successfully_reproduced",
  "reproduction_unsuccessful",
];

export const REVIEW_RECOMMENDATIONS = [
  "accept",
  "accept_minor_revisions",
  "major_revision_required",
  "inconclusive",
  "reject",
];

export const GATE_STATUSES = ["pending", "passed", "failed", "not_applicable"];

// Initial engineering weights (must sum to 1.0)
export const VALIDATION_WEIGHTS = {
  problemAlignment: 0.15,
  evidenceCompleteness: 0.15,
  experimentalMethodology: 0.2,
  measuredPerformance: 0.2,
  reproducibility: 0.15,
  expertReview: 0.15,
};

export const MANDATORY_GATES = [
  "requirements_documented",
  "validation_criteria_defined",
  "experiments_completed",
  "mandatory_evidence_submitted",
  "linked_to_solution_version",
  "limitations_disclosed",
  "expert_review_completed",
  "critical_objections_resolved",
];

export function interpretValidationScore(score) {
  if (score === null || score === undefined) return "insufficient_evidence";
  if (score >= 80) return "strong_supporting_evidence";
  if (score >= 60) return "moderate_supporting_evidence";
  if (score >= 40) return "significant_evidence_gaps";
  return "insufficient_supporting_evidence";
}

export const VALIDATION_AI_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
