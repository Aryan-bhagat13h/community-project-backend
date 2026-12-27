export const GRAPH_ALGORITHM_VERSION = "kg-v1.0";

function parseNum(envKey, fallback) {
  const n = Number(process.env[envKey]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export const NODE_TYPES = [
  "problem",
  "technology",
  "skill",
  "domain",
  "category",
  "project",
  "research_interest",
  // Stage 5 Failure-Aware Knowledge Memory
  "solution_attempt",
  "failure_category",
  "limitation",
  "lesson_learned",
  "experimental_condition",
  "methodology",
  // Stage 6 Project Continuity
  "project_snapshot",
  "handover_package",
  "continuation_project",
  "milestone",
];

export const RELATIONSHIP_TYPES = [
  // Problem-to-problem
  "RELATED_TO",
  "SIMILAR_TO",
  "SHARES_DOMAIN_WITH",
  "SHARES_TECHNOLOGY_WITH",
  "SHARES_SKILLS_WITH",
  "POTENTIALLY_DEPENDS_ON",
  "POTENTIAL_SUBPROBLEM_OF",
  // Problem-to-technology
  "USES_TECHNOLOGY",
  "MAY_USE_TECHNOLOGY",
  // Problem-to-skill
  "REQUIRES_SKILL",
  "BENEFITS_FROM_SKILL",
  // Problem-to-domain / category
  "BELONGS_TO_DOMAIN",
  "BELONGS_TO_CATEGORY",
  // Project-to-problem
  "ADDRESSES_PROBLEM",
  // Technology-to-skill
  "ASSOCIATED_WITH_SKILL",
  // Stage 5 Knowledge Memory relationships
  "ATTEMPTED_FOR",
  "PRODUCED_FAILURE",
  "PRODUCED_SUCCESS",
  "PRODUCED_PARTIAL_RESULT",
  "HAS_LIMITATION",
  "HAS_FAILURE_REASON",
  "OBSERVED_UNDER",
  "GENERATED_LESSON",
  "SUPPORTED_BY_EVIDENCE",
  "IMPROVES_ON",
  "REPEATS_APPROACH",
  "ADDRESSES_LIMITATION",
  "CONTRADICTS_FINDING",
  // Stage 6 Project Continuity relationships
  "CONTINUES",
  "DERIVED_FROM",
  "EXTENDS",
  "HAS_HANDOVER",
  "HAS_SNAPSHOT",
  "INHERITS_KNOWLEDGE",
  "RESOLVES_ISSUE",
  "BUILDS_UPON",
  "CONTRIBUTED_TO",
];

export const SYMMETRIC_RELATIONSHIPS = new Set([
  "RELATED_TO",
  "SIMILAR_TO",
  "SHARES_DOMAIN_WITH",
  "SHARES_TECHNOLOGY_WITH",
  "SHARES_SKILLS_WITH",
]);

export const DEPENDENCY_RELATIONSHIPS = new Set([
  "POTENTIALLY_DEPENDS_ON",
  "POTENTIAL_SUBPROBLEM_OF",
]);

export const VALIDATION_STATUSES = [
  "automatically_generated",
  "pending_review",
  "verified",
  "rejected",
];

export const GENERATION_METHODS = [
  "metadata",
  "semantic_similarity",
  "rule_based",
  "ai_assisted",
  "manually_verified",
];

export function getGraphScoringWeights(ablation = "default") {
  const base = {
    semantic: parseNum("KG_WEIGHT_SEMANTIC", 0.35),
    skills: parseNum("KG_WEIGHT_SKILLS", 0.2),
    technologies: parseNum("KG_WEIGHT_TECHNOLOGIES", 0.2),
    domain: parseNum("KG_WEIGHT_DOMAIN", 0.15),
    category: parseNum("KG_WEIGHT_CATEGORY", 0.1),
  };
  if (ablation === "no_semantic") return { ...base, semantic: 0 };
  if (ablation === "no_skills") return { ...base, skills: 0 };
  if (ablation === "no_technologies") return { ...base, technologies: 0 };
  if (ablation === "no_domain") return { ...base, domain: 0 };
  if (ablation === "no_category") return { ...base, category: 0 };
  return base;
}

export const GRAPH_THRESHOLDS = {
  strong: parseNum("KG_STRONG_THRESHOLD", 0.85),
  moderate: parseNum("KG_MODERATE_THRESHOLD", 0.65),
  weak: parseNum("KG_MIN_EDGE_STRENGTH", 0.45),
};

export const GRAPH_LIMITS = {
  maxEdgesPerProblem: Math.min(Math.max(parseNum("KG_MAX_EDGES_PER_PROBLEM", 12), 2), 30),
  candidateProblemsLimit: Math.min(Math.max(parseNum("KG_CANDIDATE_LIMIT", 80), 10), 200),
  maxTraversalDepth: Math.min(Math.max(parseNum("KG_MAX_DEPTH", 3), 1), 3),
  maxReturnedNodes: Math.min(Math.max(parseNum("KG_MAX_NODES", 40), 5), 100),
  maxReturnedEdges: Math.min(Math.max(parseNum("KG_MAX_EDGES", 80), 5), 150),
  cacheTtlMs: parseNum("KG_CACHE_TTL_MS", 10 * 60 * 1000),
  aiExtractionCandidateLimit: Math.min(Math.max(parseNum("KG_AI_PAIR_LIMIT", 3), 1), 5),
};
