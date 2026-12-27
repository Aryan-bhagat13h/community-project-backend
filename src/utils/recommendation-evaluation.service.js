import { resolveExperimentWeights } from "../config/recommendation.config.js";
import { Problem } from "../models/problem.models.js";
import { ProblemEmbedding } from "../models/problem-embedding.models.js";
import {
  buildStudentRecommendationContext,
  getRecommendationsForStudent,
} from "./recommendation.service.js";
import { computeSkillCompatibility } from "./skill-compatibility.service.js";
import { cosineSimilarity } from "./gemini.service.js";

function computeDCG(relevances, k) {
  let dcg = 0;
  for (let i = 0; i < Math.min(k, relevances.length); i++) {
    const rel = relevances[i] || 0;
    dcg += rel / Math.log2(i + 2);
  }
  return dcg;
}

export function evaluateRankingMetrics(rankedIds, relevanceMap, k = 5) {
  const topK = rankedIds.slice(0, k);
  const relevantIds = new Set(
    Object.entries(relevanceMap)
      .filter(([, rel]) => Number(rel) > 0)
      .map(([id]) => String(id))
  );

  if (topK.length === 0 || relevantIds.size === 0) {
    return { precisionAtK: 0, recallAtK: 0, f1AtK: 0, ndcgAtK: 0 };
  }

  let hits = 0;
  const rels = topK.map((id) => {
    const r = Number(relevanceMap[id]) || 0;
    if (r > 0) hits++;
    return r;
  });

  const precisionAtK = hits / topK.length;
  const recallAtK = hits / relevantIds.size;
  const f1AtK =
    precisionAtK + recallAtK > 0
      ? (2 * precisionAtK * recallAtK) / (precisionAtK + recallAtK)
      : 0;

  const idealRels = Object.values(relevanceMap)
    .map((v) => Math.max(0, Number(v) || 0))
    .sort((a, b) => b - a);

  const dcg = computeDCG(rels, k);
  const idcg = computeDCG(idealRels, k);
  const ndcgAtK = idcg > 0 ? dcg / idcg : 0;

  return {
    precisionAtK: Number(precisionAtK.toFixed(4)),
    recallAtK: Number(recallAtK.toFixed(4)),
    f1AtK: Number(f1AtK.toFixed(4)),
    ndcgAtK: Number(ndcgAtK.toFixed(4)),
  };
}

function computeDiversityRate(problemsById, rankedIds, k) {
  const topK = rankedIds.slice(0, k);
  if (topK.length === 0) return 0;
  const cats = new Set(topK.map((id) => problemsById.get(id)?.category || "other"));
  return Number((cats.size / topK.length).toFixed(4));
}

/**
 * Evaluate Baselines A (Department), B (Keyword/Skill), C (Semantic) vs Proposed Hybrid
 * using an externally annotated relevance dataset (never fabricated labels).
 */
export async function runRecommendationEvaluation({
  dataset = [],
  kValues = [5, 10],
  experiment = "default",
} = {}) {
  if (!Array.isArray(dataset) || dataset.length === 0) {
    return {
      error: "Evaluation dataset must be a non-empty array of { userId, relevanceLabels }.",
    };
  }

  const eligibleProblems = await Problem.find({
    verificationStatus: "verified",
    isDeleted: false,
    isRejected: { $ne: true },
  })
    .select("title description category subCategory problemType severity urgency skills departments tags technologies")
    .lean();

  const problemsById = new Map(eligibleProblems.map((p) => [String(p._id), p]));
  const embDocs = await ProblemEmbedding.find({
    problem: { $in: eligibleProblems.map((p) => p._id) },
    status: "ready",
  })
    .select("problem embedding")
    .lean();
  const embMap = new Map(embDocs.map((d) => [String(d.problem), d.embedding]));

  const methods = ["baseline_department", "baseline_skill_keyword", "baseline_semantic", "proposed_hybrid"];
  const aggregates = {};
  for (const m of methods) {
    aggregates[m] = { latencies: [], coverageIds: new Set(), byK: {} };
    for (const k of kValues) {
      aggregates[m].byK[k] = { precision: [], recall: [], f1: [], ndcg: [], diversity: [] };
    }
  }

  for (const sample of dataset) {
    const { userId, relevanceLabels = {} } = sample;
    if (!userId) continue;

    const ctx = await buildStudentRecommendationContext(userId);
    const dept = String(ctx.academicProfile.department || "").toLowerCase();

    // Baseline A: Department-only
    const tA0 = Date.now();
    const rankA = eligibleProblems
      .map((p) => ({
        id: String(p._id),
        score:
          dept && (p.departments || []).some((d) => String(d).toLowerCase().includes(dept))
            ? 1
            : 0,
      }))
      .sort((a, b) => b.score - a.score)
      .map((x) => x.id);
    aggregates.baseline_department.latencies.push(Date.now() - tA0);

    // Baseline B: Skill & keyword only
    const tB0 = Date.now();
    const rankB = eligibleProblems
      .map((p) => {
        const sk = computeSkillCompatibility({
          studentSkills: ctx.academicProfile.skills,
          requiredSkills: p.skills || [],
          optionalSkills: p.technologies || [],
        });
        return { id: String(p._id), score: sk.score ?? 0 };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.id);
    aggregates.baseline_skill_keyword.latencies.push(Date.now() - tB0);

    // Baseline C: Semantic-only (using interest embedding if cached/available)
    const tC0 = Date.now();
    const rankC = eligibleProblems
      .map((p) => {
        const vec = embMap.get(String(p._id));
        const sim =
          ctx.interestEmbedding && vec
            ? Math.max(0, cosineSimilarity(ctx.interestEmbedding, vec))
            : 0;
        return { id: String(p._id), score: sim };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.id);
    aggregates.baseline_semantic.latencies.push(Date.now() - tC0);

    // Proposed Multi-Factor Hybrid
    const maxK = Math.max(...kValues, 10);
    const tP0 = Date.now();
    const propRes = await getRecommendationsForStudent(userId, {
      limit: maxK,
      forceRefresh: true,
      experiment,
      includeGeneral: true,
    });
    aggregates.proposed_hybrid.latencies.push(Date.now() - tP0);
    const rankP = (propRes.recommendations || []).map((r) => String(r.problemId));

    const rankings = {
      baseline_department: rankA,
      baseline_skill_keyword: rankB,
      baseline_semantic: rankC,
      proposed_hybrid: rankP,
    };

    for (const m of methods) {
      const rIds = rankings[m];
      for (const k of kValues) {
        rIds.slice(0, k).forEach((id) => aggregates[m].coverageIds.add(id));
        const metrics = evaluateRankingMetrics(rIds, relevanceLabels, k);
        aggregates[m].byK[k].precision.push(metrics.precisionAtK);
        aggregates[m].byK[k].recall.push(metrics.recallAtK);
        aggregates[m].byK[k].f1.push(metrics.f1AtK);
        aggregates[m].byK[k].ndcg.push(metrics.ndcgAtK);
        aggregates[m].byK[k].diversity.push(computeDiversityRate(problemsById, rIds, k));
      }
    }
  }

  const avg = (arr) =>
    arr.length > 0 ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(4)) : 0;

  const summary = {};
  for (const m of methods) {
    summary[m] = {
      avgLatencyMs: avg(aggregates[m].latencies),
      catalogCoverage:
        eligibleProblems.length > 0
          ? Number((aggregates[m].coverageIds.size / eligibleProblems.length).toFixed(4))
          : 0,
      metricsByK: {},
    };
    for (const k of kValues) {
      summary[m].metricsByK[`@${k}`] = {
        precision: avg(aggregates[m].byK[k].precision),
        recall: avg(aggregates[m].byK[k].recall),
        f1: avg(aggregates[m].byK[k].f1),
        ndcg: avg(aggregates[m].byK[k].ndcg),
        diversity: avg(aggregates[m].byK[k].diversity),
      };
    }
  }

  return {
    experiment,
    weights: resolveExperimentWeights(experiment),
    sampleCount: dataset.length,
    eligibleProblemCount: eligibleProblems.length,
    limitations: [
      "Evaluation metrics depend on manually annotated relevance labels provided in the evaluation dataset.",
      "Baseline C requires pre-generated ProblemEmbedding and student interest vectors.",
    ],
    results: summary,
  };
}
