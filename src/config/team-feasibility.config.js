export const TEAM_FORMATION_ALGORITHM_VERSION = "tf-v1.0";
export const FEASIBILITY_ALGORITHM_VERSION = "feas-v1.0";

export const PROFICIENCY_LEVELS = ["beginner", "intermediate", "advanced", "expert"];
export const PROFICIENCY_RANK = {
  beginner: 1,
  intermediate: 2,
  advanced: 3,
  expert: 4,
};

export const SKILL_VERIFICATION_STATUSES = [
  "self_reported",
  "project_demonstrated",
  "faculty_verified",
];

// Initial engineering defaults (must sum to 1.0)
export const MATCH_WEIGHTS = {
  requiredSkillRelevance: 0.3,
  complementaryContribution: 0.2,
  researchInterestAlignment: 0.15,
  previousProjectExperience: 0.15,
  availabilityCompatibility: 0.1,
  domainKnowledge: 0.1,
};

// Initial engineering defaults (must sum to 1.0)
export const FEASIBILITY_WEIGHTS = {
  technical: 0.3,
  resource: 0.2,
  time: 0.2,
  research: 0.15,
  operational: 0.1,
  financial: 0.05,
};

export const COMPLEXITY_LEVELS = ["low", "medium", "medium_high", "high", "very_high"];
export const RISK_CATEGORIES = [
  "technical",
  "resource",
  "time",
  "financial",
  "data_availability",
  "research_uncertainty",
  "team_dependency",
  "external_dependency",
  "validation",
  "project_continuity",
];

export const RISK_LEVEL_SCORES = {
  low: 1,
  medium: 2,
  high: 3,
};

export function computeRiskLevel(probability = "medium", impact = "medium") {
  const score = (RISK_LEVEL_SCORES[probability] || 2) * (RISK_LEVEL_SCORES[impact] || 2);
  if (score >= 6) return "critical";
  if (score >= 4) return "high";
  if (score >= 2) return "medium";
  return "low";
}

export function interpretFeasibilityScore(score) {
  if (score === null || score === undefined) return "insufficient_data";
  if (score >= 80) return "high_feasibility";
  if (score >= 60) return "moderate_feasibility";
  if (score >= 40) return "significant_challenges";
  return "low_feasibility";
}

export const REQUIREMENT_EXTRACTION_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
