import { GRAPH_ALGORITHM_VERSION, GRAPH_THRESHOLDS } from "../config/knowledge-graph.config.js";
import { Problem } from "../models/problem.models.js";
import { ProblemEmbedding } from "../models/problem-embedding.models.js";
import { cosineSimilarity } from "./gemini.service.js";
import { computeHybridEdgeStrength } from "./knowledge-graph.service.js";

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9+#]+/)
    .filter((t) => t.length >= 2);
}

function jaccard(a, b) {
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

function canonicalPairKey(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? `${sa}:${sb}` : `${sb}:${sa}`;
}

function computePairMetrics(predictedPairs, groundTruthSet) {
  if (predictedPairs.length === 0) {
    return { precision: 0, recall: 0, f1: 0, truePositives: 0, predictedCount: 0 };
  }
  let tp = 0;
  for (const key of predictedPairs) {
    if (groundTruthSet.has(key)) tp++;
  }
  const precision = tp / predictedPairs.length;
  const recall = groundTruthSet.size > 0 ? tp / groundTruthSet.size : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    truePositives: tp,
    predictedCount: predictedPairs.length,
  };
}

/**
 * Compare Baseline A (Keyword), Baseline B (Metadata), Baseline C (Semantic-Only)
 * vs Proposed Hybrid Knowledge Graph on an externally annotated pair dataset.
 */
export async function runKnowledgeGraphEvaluation({
  groundTruthPairs = [],
  threshold = GRAPH_THRESHOLDS.weak,
  ablation = "default",
} = {}) {
  if (!Array.isArray(groundTruthPairs) || groundTruthPairs.length === 0) {
    return { error: "groundTruthPairs must be a non-empty array of { sourceId, targetId }." };
  }

  const problems = await Problem.find({
    verificationStatus: "verified",
    isDeleted: false,
    isRejected: { $ne: true },
  })
    .select("title description category departments skills technologies")
    .lean();

  const embDocs = await ProblemEmbedding.find({
    problem: { $in: problems.map((p) => p._id) },
    status: "ready",
  })
    .select("problem embedding")
    .lean();
  const embMap = new Map(embDocs.map((d) => [String(d.problem), d.embedding]));

  const groundTruthSet = new Set(
    groundTruthPairs
      .filter((p) => p?.sourceId && p?.targetId)
      .map((p) => canonicalPairKey(p.sourceId, p.targetId))
  );

  const predKeyword = [];
  const predMetadata = [];
  const predSemantic = [];
  const predHybrid = [];
  let crossDomainHybrid = 0;
  const connectedHybridNodes = new Set();

  const tStart = Date.now();
  for (let i = 0; i < problems.length; i++) {
    for (let j = i + 1; j < problems.length; j++) {
      const a = problems[i];
      const b = problems[j];
      const key = canonicalPairKey(a._id, b._id);
      const vecA = embMap.get(String(a._id)) || null;
      const vecB = embMap.get(String(b._id)) || null;

      // Baseline A: Keyword overlap
      const kwScore = jaccard(
        tokenize(`${a.title} ${(a.description || []).join(" ")}`),
        tokenize(`${b.title} ${(b.description || []).join(" ")}`)
      );
      if (kwScore >= 0.2) predKeyword.push(key);

      // Baseline B: Metadata-only (no semantic)
      const metaCalc = computeHybridEdgeStrength(a, b, null, null, "no_semantic");
      if (metaCalc.strength >= threshold) predMetadata.push(key);

      // Baseline C: Semantic-only
      const semScore = vecA && vecB ? Math.max(0, cosineSimilarity(vecA, vecB)) : 0;
      if (semScore >= threshold) predSemantic.push(key);

      // Proposed Hybrid
      const hybCalc = computeHybridEdgeStrength(a, b, vecA, vecB, ablation);
      if (hybCalc.strength >= threshold) {
        predHybrid.push(key);
        connectedHybridNodes.add(String(a._id));
        connectedHybridNodes.add(String(b._id));
        if (hybCalc.relationshipScope !== "intra_domain") {
          crossDomainHybrid++;
        }
      }
    }
  }
  const evalLatencyMs = Date.now() - tStart;

  const possiblePairs = problems.length > 1 ? (problems.length * (problems.length - 1)) / 2 : 1;

  return {
    algorithmVersion: GRAPH_ALGORITHM_VERSION,
    ablation,
    threshold,
    problemCount: problems.length,
    groundTruthCount: groundTruthSet.size,
    evalLatencyMs,
    graphMetrics: {
      graphCoverage:
        problems.length > 0
          ? Number((connectedHybridNodes.size / problems.length).toFixed(4))
          : 0,
      crossDomainRate:
        predHybrid.length > 0
          ? Number((crossDomainHybrid / predHybrid.length).toFixed(4))
          : 0,
      graphDensity: Number((predHybrid.length / possiblePairs).toFixed(4)),
    },
    baselines: {
      baseline_keyword: computePairMetrics(predKeyword, groundTruthSet),
      baseline_metadata: computePairMetrics(predMetadata, groundTruthSet),
      baseline_semantic: computePairMetrics(predSemantic, groundTruthSet),
      proposed_hybrid: computePairMetrics(predHybrid, groundTruthSet),
    },
    limitations: [
      "Metrics depend on externally annotated groundTruthPairs.",
      "Baseline C depends on pre-generated ProblemEmbedding vectors.",
    ],
  };
}
