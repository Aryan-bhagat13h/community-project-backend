import crypto from "crypto";

const SENSITIVE_KEYS = new Set([
  "password",
  "refreshtoken",
  "accesstoken",
  "email",
  "phone",
  "mobile",
  "contact",
  "address",
  "token",
  "apikey",
]);

export function sha256Hex(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

/**
 * Strip sensitive/PII fields from exported research records.
 */
export function sanitizeResearchRecord(record = {}) {
  if (!record || typeof record !== "object") return record;
  const clean = {};
  for (const [k, v] of Object.entries(record)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) continue;
    clean[k] = v;
  }
  return clean;
}

/**
 * Deterministic dataset quality report without mutating source records.
 */
export function assessDatasetQuality(records = []) {
  const totalRecords = Array.isArray(records) ? records.length : 0;
  if (totalRecords === 0) {
    return {
      totalRecords: 0,
      validRecords: 0,
      invalidRecords: 0,
      duplicateRecords: 0,
      missingFieldCounts: {},
      categoryDistribution: {},
      completenessPercent: 0,
      limitations: ["Dataset contains zero records."],
    };
  }

  const allKeys = new Set();
  const seenHashes = new Set();
  let duplicateRecords = 0;
  let invalidRecords = 0;
  const missingFieldCounts = {};
  const categoryDistribution = {};

  for (const row of records) {
    if (!row || typeof row !== "object") {
      invalidRecords += 1;
      continue;
    }
    const h = sha256Hex(row);
    if (seenHashes.has(h)) duplicateRecords += 1;
    else seenHashes.add(h);

    for (const k of Object.keys(row)) allKeys.add(k);
    if (row.category) {
      const c = String(row.category);
      categoryDistribution[c] = (categoryDistribution[c] || 0) + 1;
    }
  }

  let totalCells = 0;
  let filledCells = 0;
  for (const row of records) {
    if (!row || typeof row !== "object") continue;
    for (const k of allKeys) {
      totalCells += 1;
      const v = row[k];
      if (v === undefined || v === null || v === "") {
        missingFieldCounts[k] = (missingFieldCounts[k] || 0) + 1;
      } else {
        filledCells += 1;
      }
    }
  }

  return {
    totalRecords,
    validRecords: totalRecords - invalidRecords,
    invalidRecords,
    duplicateRecords,
    missingFieldCounts,
    categoryDistribution,
    fields: [...allKeys],
    completenessPercent: totalCells > 0 ? Math.round((filledCells / totalCells) * 100) : 0,
    limitations:
      duplicateRecords > 0
        ? [`Detected ${duplicateRecords} duplicate record(s).`]
        : [],
  };
}

// ==================== IR & CLASSIFICATION METRICS ====================

export function precisionAtK(predictedIds = [], relevantSet = new Set(), k = 5) {
  const top = predictedIds.slice(0, k);
  if (top.length === 0) return 0;
  const hits = top.filter((id) => relevantSet.has(String(id))).length;
  return Number((hits / k).toFixed(4));
}

export function recallAtK(predictedIds = [], relevantSet = new Set(), k = 5) {
  if (relevantSet.size === 0) return null;
  const top = predictedIds.slice(0, k);
  const hits = top.filter((id) => relevantSet.has(String(id))).length;
  return Number((hits / relevantSet.size).toFixed(4));
}

export function f1Score(precision, recall) {
  if (precision === null || recall === null || precision + recall === 0) return 0;
  return Number(((2 * precision * recall) / (precision + recall)).toFixed(4));
}

export function reciprocalRank(predictedIds = [], relevantSet = new Set()) {
  for (let i = 0; i < predictedIds.length; i += 1) {
    if (relevantSet.has(String(predictedIds[i]))) {
      return Number((1 / (i + 1)).toFixed(4));
    }
  }
  return 0;
}

export function ndcgAtK(predictedIds = [], relevantSet = new Set(), k = 5) {
  if (relevantSet.size === 0) return null;
  const top = predictedIds.slice(0, k);
  let dcg = 0;
  for (let i = 0; i < top.length; i += 1) {
    if (relevantSet.has(String(top[i]))) {
      dcg += 1 / Math.log2(i + 2);
    }
  }
  const idealHits = Math.min(k, relevantSet.size);
  let idcg = 0;
  for (let i = 0; i < idealHits; i += 1) {
    idcg += 1 / Math.log2(i + 2);
  }
  return idcg === 0 ? 0 : Number((dcg / idcg).toFixed(4));
}

export function computeBinaryConfusionMatrix(pairs = []) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const p of pairs) {
    const actual = Boolean(p.actual);
    const predicted = Boolean(p.predicted);
    if (actual && predicted) tp += 1;
    else if (!actual && predicted) fp += 1;
    else if (!actual && !predicted) tn += 1;
    else fn += 1;
  }
  const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : 0;
  const recall = tp + fn > 0 ? Number((tp / (tp + fn)).toFixed(4)) : 0;
  const f1 = f1Score(precision, recall);
  const fpr = fp + tn > 0 ? Number((fp / (fp + tn)).toFixed(4)) : 0;
  const fnr = fn + tp > 0 ? Number((fn / (fn + tp)).toFixed(4)) : 0;
  return { tp, fp, tn, fn, precision, recall, f1, fpr, fnr };
}

// ==================== DESCRIPTIVE & PAIRED STATS ====================

export function computeDescriptiveStats(values = []) {
  const nums = (Array.isArray(values) ? values : [])
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (nums.length === 0) return null;

  const sorted = [...nums].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const median =
    n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const variance =
    n > 1 ? sorted.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1) : 0;
  const stdDev = Math.sqrt(variance);
  const q1 = sorted[Math.floor((n - 1) * 0.25)];
  const q3 = sorted[Math.floor((n - 1) * 0.75)];
  const ciHalfWidth = n > 1 ? (1.96 * stdDev) / Math.sqrt(n) : 0;

  return {
    n,
    mean: Number(mean.toFixed(4)),
    median: Number(median.toFixed(4)),
    min: Number(sorted[0].toFixed(4)),
    max: Number(sorted[n - 1].toFixed(4)),
    variance: Number(variance.toFixed(4)),
    stdDev: Number(stdDev.toFixed(4)),
    iqr: Number((q3 - q1).toFixed(4)),
    ci95: [Number((mean - ciHalfWidth).toFixed(4)), Number((mean + ciHalfWidth).toFixed(4))],
  };
}

/**
 * Deterministic paired comparison (baseline vs proposed).
 * Reports paired mean difference, Cohen's dz effect size, t-statistic, and CI95.
 * Note: Does NOT claim statistical significance without formal external critical-table verification.
 */
export function computePairedComparison(baselineValues = [], proposedValues = []) {
  const n = Math.min(baselineValues.length, proposedValues.length);
  if (n < 2) {
    return {
      valid: false,
      reason: "At least 2 paired observations are required.",
    };
  }
  const diffs = [];
  for (let i = 0; i < n; i += 1) {
    const b = Number(baselineValues[i]);
    const p = Number(proposedValues[i]);
    if (Number.isFinite(b) && Number.isFinite(p)) {
      diffs.push(p - b);
    }
  }
  if (diffs.length < 2) {
    return { valid: false, reason: "Insufficient valid numeric pairs." };
  }

  const stats = computeDescriptiveStats(diffs);
  const se = stats.stdDev / Math.sqrt(diffs.length);
  const tStatistic = se > 0 ? Number((stats.mean / se).toFixed(4)) : null;
  const cohensDz = stats.stdDev > 0 ? Number((stats.mean / stats.stdDev).toFixed(4)) : null;

  return {
    valid: true,
    testName: "paired_t_summary",
    sampleSize: diffs.length,
    degreesOfFreedom: diffs.length - 1,
    meanDifference: stats.mean,
    diffStdDev: stats.stdDev,
    ci95Difference: stats.ci95,
    tStatistic,
    effectSizeCohensDz: cohensDz,
    assumptions: ["Paired observations", "Approximate normality of differences"],
    limitations: [
      "Report exact p-value using verified statistical software (e.g. SciPy/R) when publishing.",
      "Statistical significance alone does not imply practical importance.",
    ],
  };
}
