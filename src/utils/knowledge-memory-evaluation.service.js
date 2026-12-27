import {
  getFailureRelevanceWeights,
  KNOWLEDGE_MEMORY_VERSION,
} from "../config/knowledge-memory.config.js";
import { SolutionAttempt } from "../models/solution-attempt.models.js";
import { computeFailureRelevance } from "./knowledge-memory.service.js";

function computePRMetrics(retrievedIds, relevantSet, k) {
  const topK = retrievedIds.slice(0, k);
  if (topK.length === 0 || relevantSet.size === 0) {
    return { precision: 0, recall: 0, f1: 0 };
  }
  let hits = 0;
  for (const id of topK) {
    if (relevantSet.has(String(id))) hits++;
  }
  const precision = hits / topK.length;
  const recall = hits / relevantSet.size;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
  };
}

/**
 * Evaluate historical failure retrieval across Baselines A/B/C vs Proposed Context-Aware Memory.
 * Requires externally annotated relevance judgments (never fabricates labels).
 */
export async function runKnowledgeMemoryEvaluation({
  dataset = [],
  kValues = [5, 10],
  ablation = "default",
} = {}) {
  if (!Array.isArray(dataset) || dataset.length === 0) {
    return { error: "dataset must be a non-empty array of { queryContext, relevantAttemptIds }." };
  }

  const attempts = await SolutionAttempt.find({
    isDeleted: false,
    visibility: { $in: ["public", "institution"] },
  })
    .populate("problem", "title category")
    .lean();

  const methods = ["baseline_keyword", "proposed_context_aware"];
  const stats = {};
  for (const m of methods) {
    stats[m] = { latencies: [], evidenceHits: [], totalRetrieved: 0, byK: {} };
    for (const k of kValues) {
      stats[m].byK[k] = { precision: [], recall: [], f1: [] };
    }
  }

  for (const sample of dataset) {
    const queryCtx = sample.queryContext || {};
    const relSet = new Set((sample.relevantAttemptIds || []).map(String));
    const qTerms = String(queryCtx.query || queryCtx.methodology || "")
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    // Baseline: Keyword overlap
    const t0 = Date.now();
    const kwRanked = attempts
      .map((a) => {
        const blob = `${a.attemptTitle} ${a.approachDescription} ${(a.technologiesUsed || []).join(" ")}`.toLowerCase();
        const hits = qTerms.filter((t) => blob.includes(t)).length;
        return { attempt: a, score: qTerms.length > 0 ? hits / qTerms.length : 0 };
      })
      .sort((a, b) => b.score - a.score);
    stats.baseline_keyword.latencies.push(Date.now() - t0);

    // Proposed: Context-aware multi-factor relevance
    const t1 = Date.now();
    const propRanked = attempts
      .map((a) => ({
        attempt: a,
        score: computeFailureRelevance(queryCtx, a, null, null, ablation).relevanceScore,
      }))
      .sort((a, b) => b.score - a.score);
    stats.proposed_context_aware.latencies.push(Date.now() - t1);

    const runMap = {
      baseline_keyword: kwRanked,
      proposed_context_aware: propRanked,
    };

    for (const m of methods) {
      const ranked = runMap[m];
      for (const k of kValues) {
        const topK = ranked.slice(0, k);
        const ids = topK.map((r) => String(r.attempt._id));
        const pr = computePRMetrics(ids, relSet, k);
        stats[m].byK[k].precision.push(pr.precision);
        stats[m].byK[k].recall.push(pr.recall);
        stats[m].byK[k].f1.push(pr.f1);
        const withEv = topK.filter((r) =>
          ["evidence_attached", "reviewed", "independently_reproduced"].includes(
            r.attempt.evidenceQuality
          )
        ).length;
        stats[m].evidenceHits.push(topK.length > 0 ? withEv / topK.length : 0);
      }
    }
  }

  const avg = (arr) =>
    arr.length > 0 ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(4)) : 0;

  const results = {};
  for (const m of methods) {
    results[m] = {
      avgLatencyMs: avg(stats[m].latencies),
      evidenceCoverage: avg(stats[m].evidenceHits),
      metricsByK: {},
    };
    for (const k of kValues) {
      results[m].metricsByK[`@${k}`] = {
        precision: avg(stats[m].byK[k].precision),
        recall: avg(stats[m].byK[k].recall),
        f1: avg(stats[m].byK[k].f1),
      };
    }
  }

  return {
    algorithmVersion: KNOWLEDGE_MEMORY_VERSION,
    ablation,
    weights: getFailureRelevanceWeights(ablation),
    sampleCount: dataset.length,
    candidateAttemptCount: attempts.length,
    results,
    limitations: [
      "Evaluation metrics depend on externally annotated human relevance labels.",
      "Do not treat clicks or views as proof of knowledge reuse.",
    ],
  };
}
