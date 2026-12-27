import os from "os";
import { RESEARCH_FRAMEWORK_VERSION } from "../config/research.config.js";
import { AIUsageLog } from "../models/ai-usage-log.models.js";
import {
  computeBinaryConfusionMatrix,
  f1Score,
  ndcgAtK,
  precisionAtK,
  recallAtK,
  reciprocalRank,
  sha256Hex,
} from "./research-stats.service.js";

export function getRuntimeInfo() {
  return {
    frameworkVersion: RESEARCH_FRAMEWORK_VERSION,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuCount: os.cpus().length,
    totalMemMB: Math.round(os.totalmem() / (1024 * 1024)),
    timestamp: new Date().toISOString(),
  };
}

/**
 * Aggregate real Stage 1 AIUsageLog metrics for Stage 10 AI cost evaluation.
 */
export async function computeAICostEvaluation() {
  const agg = await AIUsageLog.aggregate([
    {
      $group: {
        _id: "$feature",
        requests: { $sum: 1 },
        cacheHits: { $sum: { $cond: [{ $eq: ["$cacheHit", true] }, 1, 0] } },
        inputTokens: { $sum: { $ifNull: ["$inputTokens", 0] } },
        outputTokens: { $sum: { $ifNull: ["$outputTokens", 0] } },
        estimatedCostUsd: { $sum: { $ifNull: ["$estimatedCostUsd", 0] } },
        avgLatencyMs: { $avg: { $ifNull: ["$latencyMs", 0] } },
      },
    },
    { $sort: { requests: -1 } },
  ]);

  const totals = agg.reduce(
    (acc, row) => {
      acc.requests += row.requests;
      acc.cacheHits += row.cacheHits;
      acc.inputTokens += row.inputTokens;
      acc.outputTokens += row.outputTokens;
      acc.estimatedCostUsd += row.estimatedCostUsd;
      return acc;
    },
    { requests: 0, cacheHits: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 }
  );

  return {
    totals: {
      ...totals,
      estimatedCostUsd: Number(totals.estimatedCostUsd.toFixed(6)),
      cacheHitRate:
        totals.requests > 0 ? Number((totals.cacheHits / totals.requests).toFixed(4)) : 0,
    },
    byFeature: agg.map((r) => ({
      feature: r._id || "general",
      requests: r.requests,
      cacheHits: r.cacheHits,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      estimatedCostUsd: Number(r.estimatedCostUsd.toFixed(6)),
      avgLatencyMs: Math.round(r.avgLatencyMs || 0),
    })),
    note: "Costs are estimated from Stage 1 AIUsageLog pricing configuration and should be labeled as estimates.",
  };
}

/**
 * Isolated retrieval benchmark evaluator over labelled query results.
 * Never touches production problem records.
 */
export function evaluateRetrievalPredictions(queries = [], k = 5) {
  if (!Array.isArray(queries) || queries.length === 0) {
    return { valid: false, reason: "Provide labelled query entries." };
  }
  let pSum = 0;
  let rSum = 0;
  let rCount = 0;
  let mrrSum = 0;
  let ndcgSum = 0;
  let ndcgCount = 0;

  for (const q of queries) {
    const predicted = Array.isArray(q.predictedIds) ? q.predictedIds.map(String) : [];
    const relSet = new Set((q.relevantIds || []).map(String));
    pSum += precisionAtK(predicted, relSet, k);
    const r = recallAtK(predicted, relSet, k);
    if (r !== null) {
      rSum += r;
      rCount += 1;
    }
    mrrSum += reciprocalRank(predicted, relSet);
    const nd = ndcgAtK(predicted, relSet, k);
    if (nd !== null) {
      ndcgSum += nd;
      ndcgCount += 1;
    }
  }

  const meanP = Number((pSum / queries.length).toFixed(4));
  const meanR = rCount > 0 ? Number((rSum / rCount).toFixed(4)) : 0;
  return {
    valid: true,
    k,
    queryCount: queries.length,
    precisionAtK: meanP,
    recallAtK: meanR,
    f1AtK: f1Score(meanP, meanR),
    mrr: Number((mrrSum / queries.length).toFixed(4)),
    ndcgAtK: ndcgCount > 0 ? Number((ndcgSum / ndcgCount).toFixed(4)) : 0,
  };
}

/**
 * Evaluate duplicate detection pairs across a similarity threshold.
 */
export function evaluateDuplicateThreshold(pairs = [], threshold = 0.8) {
  const mapped = pairs.map((p) => ({
    actual: Boolean(p.isDuplicate),
    predicted: Number(p.similarity) >= Number(threshold),
  }));
  return {
    threshold: Number(threshold),
    pairCount: pairs.length,
    ...computeBinaryConfusionMatrix(mapped),
  };
}

export function buildExperimentManifest(experimentRun, dataset = null) {
  const manifest = {
    frameworkVersion: RESEARCH_FRAMEWORK_VERSION,
    experimentId: String(experimentRun._id),
    studyId: String(experimentRun.study),
    researchQuestionCode: experimentRun.researchQuestionCode,
    algorithmName: experimentRun.algorithmName,
    algorithmVersion: experimentRun.algorithmVersion,
    benchmarkType: experimentRun.benchmarkType,
    isBaseline: experimentRun.isBaseline,
    enabledComponents: experimentRun.enabledComponents || [],
    disabledComponents: experimentRun.disabledComponents || [],
    configuration: experimentRun.configuration || {},
    randomSeed: experimentRun.randomSeed,
    dataset: dataset
      ? {
          id: String(dataset._id),
          name: dataset.name,
          version: dataset.version,
          datasetType: dataset.datasetType,
          contentHash: dataset.contentHash,
          recordCount: dataset.recordCount,
        }
      : null,
    metrics: experimentRun.metrics || {},
    runtimeInfo: experimentRun.runtimeInfo || getRuntimeInfo(),
    note: "External LLM outputs may be non-deterministic across repeated runs.",
  };
  return {
    ...manifest,
    manifestHash: sha256Hex(manifest),
  };
}

/**
 * Generate clean IEEEtran LaTeX draft using ONLY actual stored study & run data.
 * Never fabricates references, DOIs, or experimental metrics.
 */
export function generateIEEELatexDraft({ study, runs = [], references = [] }) {
  const incompleteSections = [];
  if (runs.length === 0) incompleteSections.push("Results (no completed experiment runs)");
  if (references.length === 0) incompleteSections.push("References (no verified references added)");

  const rqRows = (study.researchQuestions || [])
    .map((q) => `\\item \\textbf{${q.code}:} ${q.question}`)
    .join("\n");

  const runRows = runs
    .map((r) => {
      const mStr = Object.entries(r.metrics || {})
        .slice(0, 4)
        .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
        .join(", ");
      return `${r.algorithmName} (${r.researchQuestionCode || "-"}) & ${r.isBaseline ? "Baseline" : "Proposed"} & ${mStr || "N/A"} \\\\`;
    })
    .join("\n");

  const bibItems = references
    .map((ref) => {
      const tag = ref.verified ? "" : " [UNVERIFIED]";
      return `\\bibitem{${ref.key}} ${ref.authors || "Author(s)"}, ``${ref.title},'' ${ref.venue || "Venue"}, ${ref.year || "Year"}.${tag}`;
    })
    .join("\n");

  const latexContent = `\\documentclass[conference]{IEEEtran}
\\usepackage{booktabs}
\\begin{document}
\\title{${study.title}}
\\maketitle

\\begin{abstract}
Draft abstract pending finalized experimental results for ${study.title}.
\\end{abstract}

\\section{Introduction}
${study.description || "Describe the problem context and research gap."}

\\section{Research Questions}
\\begin{itemize}
${rqRows || "\\item [No research questions defined yet]"}
\\end{itemize}

\\section{Experimental Results}
\\begin{table}[htbp]
\\caption{Recorded Experiment Runs (Generated from Stored Data)}
\\centering
\\begin{tabular}{lll}
\\toprule
Algorithm & Role & Key Metrics \\\\
\\midrule
${runRows || "No completed runs & - & - \\\\"}
\\bottomrule
\\end{tabular}
\\end{table}

\\section{Threats to Validity}
Internal: ${(study.threatsToValidity?.internal || []).join("; ") || "Pending documentation"}.
External: ${(study.threatsToValidity?.external || []).join("; ") || "Pending documentation"}.

\\begin{thebibliography}{00}
${bibItems || "% Add only verified BibTeX/reference entries here."}
\\end{thebibliography}
\\end{document}
`;

  return { latexContent, incompleteSections };
}
