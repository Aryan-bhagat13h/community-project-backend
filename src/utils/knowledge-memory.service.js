import crypto from "crypto";
import mongoose from "mongoose";
import {
  getFailureRelevanceWeights,
  KNOWLEDGE_MEMORY_LIMITS,
  KNOWLEDGE_MEMORY_VERSION,
} from "../config/knowledge-memory.config.js";
import { LessonLearned } from "../models/lesson-learned.models.js";
import { Problem } from "../models/problem.models.js";
import { ProblemEmbedding } from "../models/problem-embedding.models.js";
import { SolutionAttempt } from "../models/solution-attempt.models.js";
import { Team } from "../models/team-models.js";
import { cosineSimilarity } from "./gemini.service.js";
import {
  invalidateKnowledgeGraphCache,
  upsertGraphEdge,
  upsertKnowledgeNode,
} from "./knowledge-graph.service.js";
import { normalizeSkillName } from "./skill-compatibility.service.js";

const l1InsightsCache = new Map();

function hashValue(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text) {
  return normalizeText(text)
    .split(/[^a-z0-9+#]+/)
    .filter((t) => t.length >= 2);
}

function jaccard(a = [], b = []) {
  if (!a.length || !b.length) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const x of setA) {
    if (setB.has(x)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function cleanList(arr = [], max = 12) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || "").trim()).filter(Boolean))].slice(0, max);
}

export function invalidateKnowledgeMemoryCache(problemId = null) {
  if (!problemId) {
    l1InsightsCache.clear();
    return;
  }
  const needle = String(problemId);
  for (const key of l1InsightsCache.keys()) {
    if (key.includes(needle)) {
      l1InsightsCache.delete(key);
    }
  }
}

/**
 * Determine evidence quality strictly separately from outcomeStatus.
 * A failed attempt can have strong evidence quality; a successful one may be insufficient_evidence.
 */
export function computeEvidenceQuality(attemptDoc = {}) {
  if (attemptDoc.independentlyReproduced) {
    return "independently_reproduced";
  }
  const hasTestReports =
    Array.isArray(attemptDoc.relatedTestReports) && attemptDoc.relatedTestReports.length > 0;
  const hasEvidenceRefs =
    Array.isArray(attemptDoc.evidenceReferences) && attemptDoc.evidenceReferences.length > 0;
  const hasMeasurements =
    Array.isArray(attemptDoc.measurements) && attemptDoc.measurements.length > 0;
  const isReviewed = attemptDoc.reviewStatus === "reviewed";

  if (isReviewed && (hasTestReports || hasEvidenceRefs || hasMeasurements)) {
    return "reviewed";
  }
  if (hasTestReports || hasEvidenceRefs || hasMeasurements) {
    return "evidence_attached";
  }
  if (attemptDoc.actualOutcome && String(attemptDoc.actualOutcome).trim().length >= 15) {
    return "self_reported";
  }
  return "insufficient_evidence";
}

function evidenceQualityScore(label) {
  switch (label) {
    case "independently_reproduced":
      return 1.0;
    case "reviewed":
      return 0.85;
    case "evidence_attached":
      return 0.65;
    case "self_reported":
      return 0.35;
    default:
      return 0.1;
  }
}

/**
 * Build a MongoDB filter ensuring callers only see authorized SolutionAttempts / Lessons.
 */
export async function buildVisibilityFilter(user, { teamField = "team" } = {}) {
  if (!user?._id) {
    return { visibility: "public", isDeleted: false };
  }
  if (user.role === "admin" || user.role === "super_admin") {
    return { isDeleted: false };
  }

  const orClauses = [{ visibility: { $in: ["public", "institution"] } }];

  if (user.role === "student") {
    const teamIds = await Team.distinct("_id", {
      $or: [{ leader: user._id }, { teamMembers: user._id }],
    });
    if (teamIds.length > 0) {
      orClauses.push({ [teamField]: { $in: teamIds } });
    }
    orClauses.push({ createdBy: user._id });
  } else if (user.role === "faculty") {
    // Faculty can view submitted/reviewed records across teams in addition to public/institution
    orClauses.push({ reviewStatus: { $in: ["submitted", "under_review", "reviewed"] } });
  }

  return { isDeleted: false, $or: orClauses };
}

export async function canUserAccessAttempt(user, attemptDoc) {
  if (!attemptDoc || attemptDoc.isDeleted) return false;
  if (!user?._id) return attemptDoc.visibility === "public";
  if (user.role === "admin" || user.role === "super_admin") return true;
  if (["public", "institution"].includes(attemptDoc.visibility)) return true;
  if (String(attemptDoc.createdBy) === String(user._id)) return true;

  if (user.role === "student") {
    const isMember = await Team.exists({
      _id: attemptDoc.team,
      $or: [{ leader: user._id }, { teamMembers: user._id }],
    });
    return Boolean(isMember);
  }
  if (user.role === "faculty") {
    return ["submitted", "under_review", "reviewed", "rejected"].includes(
      attemptDoc.reviewStatus
    );
  }
  return false;
}

function conditionsToString(cond = {}) {
  if (!cond || typeof cond !== "object") return "";
  return [
    cond.environment,
    cond.datasetCharacteristics,
    cond.hardwareSpecs,
    cond.softwareVersions,
    cond.budgetConstraints,
    cond.testingConditions,
    cond.inputParameters,
    cond.performanceRequirements,
    cond.resourceAvailability,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Context-aware historical failure relevance scoring.
 * IMPORTANT: Represents historical relevance, NOT probability of future failure.
 */
export function computeFailureRelevance(
  queryCtx = {},
  attemptDoc = {},
  queryVec = null,
  attemptVec = null,
  ablation = "default"
) {
  const weights = getFailureRelevanceWeights(ablation);

  const sameProblem =
    queryCtx.problemId &&
    attemptDoc.problem &&
    String(queryCtx.problemId) === String(attemptDoc.problem._id || attemptDoc.problem);

  const hasSem =
    sameProblem ||
    (Array.isArray(queryVec) &&
      Array.isArray(attemptVec) &&
      queryVec.length > 0 &&
      queryVec.length === attemptVec.length);
  const problemSemantic = sameProblem
    ? 1
    : hasSem
      ? Math.max(0, cosineSimilarity(queryVec, attemptVec))
      : null;

  const qTech = (queryCtx.technologies || []).map(normalizeSkillName).filter(Boolean);
  const aTech = (attemptDoc.technologiesUsed || []).map(normalizeSkillName).filter(Boolean);
  const technology = qTech.length > 0 && aTech.length > 0 ? jaccard(qTech, aTech) : null;

  const qCondStr = conditionsToString(queryCtx.experimentalConditions) || queryCtx.conditionText || "";
  const aCondStr =
    conditionsToString(attemptDoc.experimentalConditions) ||
    (attemptDoc.failureReasons || []).map((f) => f.observedCondition).filter(Boolean).join(" ");
  const qCondToks = tokenize(qCondStr);
  const aCondToks = tokenize(aCondStr);
  const condition = qCondToks.length > 0 && aCondToks.length > 0 ? jaccard(qCondToks, aCondToks) : null;

  const qMethToks = tokenize(queryCtx.methodology || queryCtx.approachDescription || "");
  const aMethToks = tokenize(`${attemptDoc.methodology || ""} ${attemptDoc.approachDescription || ""}`);
  const methodology = qMethToks.length > 0 && aMethToks.length > 0 ? jaccard(qMethToks, aMethToks) : null;

  const qDom = normalizeText(queryCtx.domain || queryCtx.category || "");
  const aDom = normalizeText(attemptDoc.domain || attemptDoc.problem?.category || "");
  const domain = qDom && aDom ? (qDom === aDom ? 1 : 0.2) : null;

  const eqLabel = attemptDoc.evidenceQuality || computeEvidenceQuality(attemptDoc);
  const evidenceQuality = evidenceQualityScore(eqLabel);

  const rawFactors = {
    problemSemantic,
    technology,
    condition,
    methodology,
    domain,
    evidenceQuality,
  };

  let activeWeight = 0;
  let weightedSum = 0;
  for (const [k, val] of Object.entries(rawFactors)) {
    const w = weights[k] || 0;
    if (val !== null && Number.isFinite(val) && w > 0) {
      activeWeight += w;
      weightedSum += val * w;
    }
  }

  const relevanceScore = activeWeight > 0 ? Number((weightedSum / activeWeight).toFixed(4)) : 0;

  const reasons = [];
  if (sameProblem) reasons.push("Same problem");
  else if (problemSemantic !== null && problemSemantic >= 0.55) {
    reasons.push("Related problem context");
  }
  const sharedTech = [...new Set(qTech.filter((t) => aTech.includes(t)))];
  if (sharedTech.length > 0) {
    reasons.push(`Shared technologies: ${sharedTech.slice(0, 4).join(", ")}`);
  }
  if (condition !== null && condition >= 0.25) {
    reasons.push("Similar experimental conditions");
  }
  if (methodology !== null && methodology >= 0.25) {
    reasons.push("Similar methodology");
  }
  if (eqLabel === "reviewed" || eqLabel === "independently_reproduced") {
    reasons.push(`Evidence status: ${eqLabel.replace(/_/g, " ")}`);
  }

  return {
    relevanceScore,
    factorContributions: {
      problemSemantic: problemSemantic !== null ? Number(problemSemantic.toFixed(4)) : null,
      technology: technology !== null ? Number(technology.toFixed(4)) : null,
      condition: condition !== null ? Number(condition.toFixed(4)) : null,
      methodology: methodology !== null ? Number(methodology.toFixed(4)) : null,
      domain,
      evidenceQuality,
    },
    sharedTechnologies: sharedTech,
    evidenceQuality: eqLabel,
    explanation: reasons.length > 0 ? reasons.join(" • ") : "Historical attempt in related domain",
  };
}

export function classifyWarningLevel(relevanceScore, evidenceQuality) {
  const strongEvidence = ["evidence_attached", "reviewed", "independently_reproduced"].includes(
    evidenceQuality
  );
  if (
    relevanceScore >= KNOWLEDGE_MEMORY_LIMITS.strongWarningThreshold &&
    strongEvidence
  ) {
    return "strong_evidence_of_limitation";
  }
  if (relevanceScore >= KNOWLEDGE_MEMORY_LIMITS.relevantWarningThreshold) {
    return "relevant_limitation";
  }
  return "informational";
}

/**
 * Deterministic side-by-side comparison between a historical attempt and a proposed approach.
 */
export function compareAttemptWithProposal(historicalAttempt, proposal = {}) {
  const hTech = cleanList(historicalAttempt.technologiesUsed).map(normalizeSkillName);
  const pTech = cleanList(proposal.technologiesUsed || proposal.technologies).map(
    normalizeSkillName
  );
  const sharedTechnologies = [...new Set(hTech.filter((t) => pTech.includes(t)))];
  const newTechnologies = [...new Set(pTech.filter((t) => !hTech.includes(t)))];
  const removedTechnologies = [...new Set(hTech.filter((t) => !pTech.includes(t)))];

  const hCond = conditionsToString(historicalAttempt.experimentalConditions);
  const pCond = conditionsToString(proposal.experimentalConditions);
  const conditionSimilarity =
    hCond && pCond ? Number(jaccard(tokenize(hCond), tokenize(pCond)).toFixed(4)) : null;

  const hMeth = `${historicalAttempt.methodology || ""} ${historicalAttempt.approachDescription || ""}`;
  const pMeth = `${proposal.methodology || ""} ${proposal.approachDescription || ""}`;
  const methodologySimilarity =
    hMeth.trim() && pMeth.trim()
      ? Number(jaccard(tokenize(hMeth), tokenize(pMeth)).toFixed(4))
      : null;

  const keyDifferences = [];
  if (newTechnologies.length > 0) {
    keyDifferences.push(`Introduces technology not in previous attempt: ${newTechnologies.join(", ")}`);
  }
  if (removedTechnologies.length > 0) {
    keyDifferences.push(`Drops previous technology: ${removedTechnologies.join(", ")}`);
  }
  if (conditionSimilarity !== null && conditionSimilarity < 0.4) {
    keyDifferences.push("Experimental conditions differ substantially from the previous attempt.");
  }

  return {
    historicalAttempt: {
      id: String(historicalAttempt._id),
      attemptTitle: historicalAttempt.attemptTitle,
      outcomeStatus: historicalAttempt.outcomeStatus,
      evidenceQuality: historicalAttempt.evidenceQuality,
      technologiesUsed: historicalAttempt.technologiesUsed || [],
      experimentalConditions: historicalAttempt.experimentalConditions || {},
      limitations: historicalAttempt.limitations || [],
      failureReasons: historicalAttempt.failureReasons || [],
      lessonsLearned: historicalAttempt.lessonsLearned || [],
    },
    proposedApproach: {
      attemptTitle: proposal.attemptTitle || "Proposed Approach",
      technologiesUsed: cleanList(proposal.technologiesUsed || proposal.technologies),
      experimentalConditions: proposal.experimentalConditions || {},
      methodology: proposal.methodology || "",
      objective: proposal.objective || "",
    },
    comparison: {
      sharedTechnologies,
      newTechnologies,
      removedTechnologies,
      conditionSimilarity,
      methodologySimilarity,
      keyDifferences,
      note: "Proposed differences are unverified hypotheses until experimentally tested.",
    },
  };
}

/**
 * Sync an authorized (institution/public) SolutionAttempt into the Stage 4 Knowledge Graph.
 */
export async function syncAttemptToKnowledgeGraph(attemptDoc) {
  if (!attemptDoc?._id || attemptDoc.isDeleted) return null;
  // Never expose private or team-only attempts inside the shared knowledge graph
  if (!["institution", "public"].includes(attemptDoc.visibility)) {
    return null;
  }

  const attemptNode = await upsertKnowledgeNode({
    nodeType: "solution_attempt",
    entityId: attemptDoc._id,
    entityModel: "SolutionAttempt",
    name: attemptDoc.attemptTitle,
    metadata: {
      outcomeStatus: attemptDoc.outcomeStatus,
      evidenceQuality: attemptDoc.evidenceQuality,
      reviewStatus: attemptDoc.reviewStatus,
      visibility: attemptDoc.visibility,
    },
  });
  if (!attemptNode) return null;

  const problemNode = await upsertKnowledgeNode({
    nodeType: "problem",
    entityId: attemptDoc.problem,
    entityModel: "Problem",
    name: `Problem ${String(attemptDoc.problem).slice(-6)}`,
  });
  if (problemNode) {
    await upsertGraphEdge({
      sourceNodeId: attemptNode._id,
      targetNodeId: problemNode._id,
      relationshipType: "ATTEMPTED_FOR",
      relationshipScope: "attribute",
      strength: 1,
      confidence: 1,
      evidence: [`Attempt "${attemptDoc.attemptTitle}" targets this problem.`],
      explanation: `Solution attempt recorded for this problem.`,
      generationMethod: "metadata",
    });

    if (attemptDoc.outcomeStatus === "failed") {
      await upsertGraphEdge({
        sourceNodeId: attemptNode._id,
        targetNodeId: problemNode._id,
        relationshipType: "PRODUCED_FAILURE",
        relationshipScope: "attribute",
        strength: 0.9,
        confidence: 0.9,
        evidence: [`Outcome status: failed (${attemptDoc.evidenceQuality}).`],
        explanation: "Attempt resulted in a documented failure under its recorded conditions.",
        generationMethod: "metadata",
      });
    } else if (attemptDoc.outcomeStatus === "successful") {
      await upsertGraphEdge({
        sourceNodeId: attemptNode._id,
        targetNodeId: problemNode._id,
        relationshipType: "PRODUCED_SUCCESS",
        relationshipScope: "attribute",
        strength: 0.95,
        confidence: 0.9,
        evidence: [`Outcome status: successful (${attemptDoc.evidenceQuality}).`],
        explanation: "Attempt reported a successful outcome under its recorded conditions.",
        generationMethod: "metadata",
      });
    } else if (attemptDoc.outcomeStatus === "partially_successful") {
      await upsertGraphEdge({
        sourceNodeId: attemptNode._id,
        targetNodeId: problemNode._id,
        relationshipType: "PRODUCED_PARTIAL_RESULT",
        relationshipScope: "attribute",
        strength: 0.8,
        confidence: 0.85,
        evidence: [`Outcome status: partially_successful.`],
        explanation: "Attempt achieved partial success with documented limitations.",
        generationMethod: "metadata",
      });
    }
  }

  for (const fr of attemptDoc.failureReasons || []) {
    const fcNode = await upsertKnowledgeNode({
      nodeType: "failure_category",
      name: fr.category.replace(/_/g, " "),
      normalizedName: fr.category,
    });
    if (fcNode) {
      await upsertGraphEdge({
        sourceNodeId: attemptNode._id,
        targetNodeId: fcNode._id,
        relationshipType: "HAS_FAILURE_REASON",
        relationshipScope: "attribute",
        strength: 0.85,
        confidence: fr.reviewerConfirmed ? 1 : 0.75,
        evidence: [fr.description],
        explanation: `Failure categorized as ${fr.category.replace(/_/g, " ")}.`,
        generationMethod: "metadata",
      });
    }
  }

  for (const tech of cleanList(attemptDoc.technologiesUsed, 8)) {
    const norm = normalizeSkillName(tech);
    if (!norm) continue;
    const tNode = await upsertKnowledgeNode({
      nodeType: "technology",
      name: tech,
      normalizedName: norm,
    });
    if (tNode) {
      await upsertGraphEdge({
        sourceNodeId: attemptNode._id,
        targetNodeId: tNode._id,
        relationshipType: "USES_TECHNOLOGY",
        relationshipScope: "attribute",
        strength: 0.85,
        confidence: 0.9,
        evidence: [`Used in attempt "${attemptDoc.attemptTitle}".`],
        explanation: `Uses technology "${tech}".`,
        generationMethod: "metadata",
      });
    }
  }

  if (attemptDoc.parentAttempt) {
    const parentNode = await upsertKnowledgeNode({
      nodeType: "solution_attempt",
      entityId: attemptDoc.parentAttempt,
      entityModel: "SolutionAttempt",
      name: `Attempt ${String(attemptDoc.parentAttempt).slice(-6)}`,
    });
    if (parentNode) {
      await upsertGraphEdge({
        sourceNodeId: attemptNode._id,
        targetNodeId: parentNode._id,
        relationshipType: "IMPROVES_ON",
        relationshipScope: "attribute",
        strength: 0.85,
        confidence: 0.85,
        evidence: ["Linked via parentAttempt reference."],
        explanation: "Iterates upon a previous solution attempt.",
        generationMethod: "metadata",
      });
    }
  }

  invalidateKnowledgeGraphCache();
  return attemptNode;
}

/**
 * Retrieve contextual historical insights & warnings for a problem.
 */
export async function getProblemFailureInsights(problemId, user) {
  const problem = await Problem.findOne({ _id: problemId, isDeleted: false })
    .select("title category departments skills technologies")
    .lean();
  if (!problem) return null;

  const visFilter = await buildVisibilityFilter(user);
  const queryRoleKey = user?.role || "anon";
  const cacheKey = `insights:${problemId}:${queryRoleKey}:${user?._id || ""}`;
  const cached = l1InsightsCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }

  const [sameAttempts, problemEmb, lessons] = await Promise.all([
    SolutionAttempt.find({ ...visFilter, problem: problemId })
      .populate("problem", "title category")
      .sort({ createdAt: -1 })
      .limit(30)
      .lean(),
    ProblemEmbedding.findOne({ problem: problemId, status: "ready" })
      .select("embedding")
      .lean(),
    LessonLearned.find({ ...visFilter, problem: problemId })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  const queryCtx = {
    problemId,
    technologies: problem.technologies || [],
    domain: problem.category,
    category: problem.category,
  };

  const warnings = [];
  const outcomeCounts = {
    successful: 0,
    partially_successful: 0,
    failed: 0,
    inconclusive: 0,
    in_progress: 0,
    planned: 0,
  };

  for (const a of sameAttempts) {
    outcomeCounts[a.outcomeStatus] = (outcomeCounts[a.outcomeStatus] || 0) + 1;
    if (a.outcomeStatus === "failed" || a.outcomeStatus === "partially_successful") {
      const rel = computeFailureRelevance(
        queryCtx,
        a,
        problemEmb?.embedding || null,
        null
      );
      const warningLevel = classifyWarningLevel(rel.relevanceScore, a.evidenceQuality);
      warnings.push({
        attemptId: String(a._id),
        attemptTitle: a.attemptTitle,
        outcomeStatus: a.outcomeStatus,
        warningLevel,
        historicalRelevance: rel.relevanceScore,
        evidenceQuality: a.evidenceQuality,
        failureCategories: (a.failureReasons || []).map((f) => f.category),
        limitations: a.limitations || [],
        conditions: a.experimentalConditions || {},
        explanation: rel.explanation,
      });
    }
  }

  // Also fetch related-problem failure attempts if fewer than 5 direct warnings
  let relatedAttempts = [];
  if (warnings.length < 5) {
    const candidates = await SolutionAttempt.find({
      ...visFilter,
      problem: { $ne: problemId },
      outcomeStatus: { $in: ["failed", "partially_successful", "successful"] },
    })
      .populate("problem", "title category")
      .sort({ createdAt: -1 })
      .limit(KNOWLEDGE_MEMORY_LIMITS.candidatePoolLimit)
      .lean();

    relatedAttempts = candidates
      .map((a) => {
        const rel = computeFailureRelevance(queryCtx, a);
        return { attempt: a, rel };
      })
      .filter((x) => x.rel.relevanceScore >= KNOWLEDGE_MEMORY_LIMITS.minRelevanceThreshold)
      .sort((a, b) => b.rel.relevanceScore - a.rel.relevanceScore)
      .slice(0, 5)
      .map(({ attempt: a, rel }) => ({
        attemptId: String(a._id),
        attemptTitle: a.attemptTitle,
        problemTitle: a.problem?.title || null,
        outcomeStatus: a.outcomeStatus,
        evidenceQuality: a.evidenceQuality,
        historicalRelevance: rel.relevanceScore,
        explanation: rel.explanation,
        lessonsLearned: (a.lessonsLearned || []).slice(0, 2),
      }));
  }

  const payload = {
    problemId: String(problemId),
    summary: {
      totalAccessibleAttempts: sameAttempts.length,
      outcomeCounts,
      lessonsCount: lessons.length,
    },
    warnings,
    relatedAttempts,
    lessons,
    disclaimer:
      "Historical relevance indicates similarity to past documented attempts, not the probability that a new attempt will fail.",
    algorithmVersion: KNOWLEDGE_MEMORY_VERSION,
  };

  l1InsightsCache.set(cacheKey, {
    data: payload,
    expiresAt: Date.now() + KNOWLEDGE_MEMORY_LIMITS.cacheTtlMs,
  });
  return payload;
}

/**
 * Search SolutionAttempts and LessonLearned with visibility enforcement.
 */
export async function searchKnowledgeMemory(
  user,
  {
    query = "",
    domain = "",
    technology = "",
    failureCategory = "",
    outcomeStatus = "",
    reviewStatus = "",
    hasEvidence = "",
    page = 1,
    limit = 15,
  } = {}
) {
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 15, 1), 50);
  const visFilter = await buildVisibilityFilter(user);

  const attemptFilter = { ...visFilter };
  if (domain) attemptFilter.domain = new RegExp(String(domain).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (technology) {
    attemptFilter.technologiesUsed = new RegExp(
      String(technology).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i"
    );
  }
  if (failureCategory) attemptFilter["failureReasons.category"] = failureCategory;
  if (outcomeStatus) attemptFilter.outcomeStatus = outcomeStatus;
  if (reviewStatus) attemptFilter.reviewStatus = reviewStatus;
  if (hasEvidence === "true") {
    attemptFilter.evidenceQuality = {
      $in: ["evidence_attached", "reviewed", "independently_reproduced"],
    };
  }
  if (query.trim()) {
    const pat = new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    attemptFilter.$and = [
      ...(attemptFilter.$and || []),
      {
        $or: [
          { attemptTitle: pat },
          { approachDescription: pat },
          { methodology: pat },
          { limitations: pat },
          { lessonsLearned: pat },
          { technologiesUsed: pat },
        ],
      },
    ];
  }

  const lessonFilter = { ...visFilter };
  if (domain) lessonFilter.domain = new RegExp(String(domain).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (technology) {
    lessonFilter.technologies = new RegExp(
      String(technology).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i"
    );
  }
  if (reviewStatus) lessonFilter.reviewStatus = reviewStatus;
  if (query.trim()) {
    const pat = new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    lessonFilter.$and = [
      ...(lessonFilter.$and || []),
      {
        $or: [{ title: pat }, { description: pat }, { limitations: pat }, { technologies: pat }],
      },
    ];
  }

  const [attempts, totalAttempts, lessons] = await Promise.all([
    SolutionAttempt.find(attemptFilter)
      .populate("problem", "title category")
      .populate("project", "projectName status")
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    SolutionAttempt.countDocuments(attemptFilter),
    LessonLearned.find(lessonFilter)
      .populate("problem", "title category")
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
  ]);

  return {
    attempts,
    lessons,
    pagination: {
      total: totalAttempts,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(totalAttempts / safeLimit),
    },
  };
}

export async function getKnowledgeMemoryStats(user) {
  const visFilter = await buildVisibilityFilter(user);

  const [
    totalAttempts,
    outcomeAgg,
    reviewAgg,
    failureCatAgg,
    domainAgg,
    missingEvidenceCount,
    totalLessons,
  ] = await Promise.all([
    SolutionAttempt.countDocuments(visFilter),
    SolutionAttempt.aggregate([
      { $match: visFilter },
      { $group: { _id: "$outcomeStatus", count: { $sum: 1 } } },
    ]),
    SolutionAttempt.aggregate([
      { $match: visFilter },
      { $group: { _id: "$reviewStatus", count: { $sum: 1 } } },
    ]),
    SolutionAttempt.aggregate([
      { $match: visFilter },
      { $unwind: "$failureReasons" },
      { $group: { _id: "$failureReasons.category", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    SolutionAttempt.aggregate([
      { $match: { ...visFilter, domain: { $exists: true, $ne: "" } } },
      { $group: { _id: "$domain", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 },
    ]),
    SolutionAttempt.countDocuments({
      ...visFilter,
      evidenceQuality: { $in: ["insufficient_evidence", "self_reported"] },
    }),
    LessonLearned.countDocuments(visFilter),
  ]);

  const toMap = (arr) =>
    Object.fromEntries(arr.map((item) => [item._id || "unknown", item.count]));

  return {
    totalAttempts,
    totalLessons,
    missingEvidenceCount,
    byOutcome: toMap(outcomeAgg),
    byReviewStatus: toMap(reviewAgg),
    failureCategoryDistribution: failureCatAgg.map((f) => ({
      category: f._id,
      count: f.count,
    })),
    domainDistribution: domainAgg.map((d) => ({ domain: d._id, count: d.count })),
    algorithmVersion: KNOWLEDGE_MEMORY_VERSION,
  };
}

export function buildVersionSnapshot(attemptDoc) {
  return {
    attemptTitle: attemptDoc.attemptTitle,
    approachDescription: attemptDoc.approachDescription,
    methodology: attemptDoc.methodology,
    outcomeStatus: attemptDoc.outcomeStatus,
    experimentalConditions: attemptDoc.experimentalConditions,
    failureReasons: attemptDoc.failureReasons,
    limitations: attemptDoc.limitations,
    lessonsLearned: attemptDoc.lessonsLearned,
  };
}

export function computeAttemptContentHash(attemptDoc) {
  return hashValue({
    title: attemptDoc.attemptTitle,
    desc: attemptDoc.approachDescription,
    exp: attemptDoc.expectedOutcome,
    act: attemptDoc.actualOutcome,
    cond: attemptDoc.experimentalConditions,
    fr: attemptDoc.failureReasons,
    lim: attemptDoc.limitations,
  });
}
