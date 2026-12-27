import crypto from "crypto";
import {
  interpretValidationScore,
  MANDATORY_GATES,
  VALIDATION_ALGORITHM_VERSION,
  VALIDATION_WEIGHTS,
} from "../config/validation.config.js";

export function hashEvidenceContent(input) {
  return crypto.createHash("sha256").update(String(input || "")).digest("hex");
}

/**
 * Deterministic descriptive statistics over raw numeric trials.
 * Never removes outliers automatically — flags them transparently using IQR.
 */
export function computeTrialStatistics(rawTrials = []) {
  const nums = (Array.isArray(rawTrials) ? rawTrials : [])
    .map(Number)
    .filter((n) => Number.isFinite(n));

  if (nums.length === 0) return null;

  const sorted = [...nums].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const median =
    n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const min = sorted[0];
  const max = sorted[n - 1];

  const variance =
    n > 1 ? sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
  const stdDev = Math.sqrt(variance);

  // IQR outlier detection (flagged only, raw data preserved)
  const q1 = sorted[Math.floor((n - 1) * 0.25)];
  const q3 = sorted[Math.floor((n - 1) * 0.75)];
  const iqr = q3 - q1;
  const lowerFence = q1 - 1.5 * iqr;
  const upperFence = q3 + 1.5 * iqr;
  const outliers = n >= 4 ? sorted.filter((v) => v < lowerFence || v > upperFence) : [];

  return {
    sampleSize: n,
    mean: Number(mean.toFixed(4)),
    median: Number(median.toFixed(4)),
    min: Number(min.toFixed(4)),
    max: Number(max.toFixed(4)),
    stdDev: Number(stdDev.toFixed(4)),
    outliers,
    note: "Descriptive statistics only; outliers are flagged without modifying raw trials.",
  };
}

/**
 * Deterministic baseline comparison engine.
 * Explicitly handles zero baselines without fabricating percentage improvements.
 */
export function computeBaselineComparison({
  baselineValue,
  proposedValue,
  direction = "higher_is_better",
  baselineSource = "controlled_experiment",
}) {
  const b = Number(baselineValue);
  const p = Number(proposedValue);
  if (!Number.isFinite(b) || !Number.isFinite(p)) {
    return { valid: false, reason: "Numeric baseline and proposed values are required." };
  }

  const absoluteDifference = Number((p - b).toFixed(4));
  let improvementPercent = null;
  let note = null;

  if (b === 0) {
    note = "Percentage improvement cannot be computed when baseline value is zero.";
  } else if (direction === "higher_is_better") {
    improvementPercent = Number((((p - b) / Math.abs(b)) * 100).toFixed(2));
  } else if (direction === "lower_is_better") {
    improvementPercent = Number((((b - p) / Math.abs(b)) * 100).toFixed(2));
  } else {
    note = "Target-range metric compared by absolute difference only.";
  }

  const comparabilityWarning =
    baselineSource === "published_literature"
      ? "External literature baseline — test conditions may not be strictly equivalent."
      : null;

  return {
    valid: true,
    baselineValue: b,
    proposedValue: p,
    absoluteDifference,
    improvementPercent,
    direction,
    baselineSource,
    comparabilityWarning,
    note: note || "Percentage improvement alone does not establish statistical significance.",
  };
}

/**
 * Evaluate mandatory validation gates independently of numerical score.
 */
export function evaluateValidationGates(validation, hypotheses = [], experiments = []) {
  const hasTraceability = (validation.traceabilityMatrix || []).length > 0;
  const hasCriteria = (validation.successCriteria || []).length > 0 || hypotheses.length > 0;
  const hasCompletedExp = experiments.some((e) =>
    ["completed", "submitted", "inconclusive"].includes(e.status)
  );
  const hasEvidence = experiments.some((e) => (e.evidence || []).length > 0);
  const hasVersion = Boolean(validation.solutionVersion);
  const hasLimitations = (validation.limitations || []).length > 0;
  const hasExpertReview = (validation.expertReviews || []).length > 0;
  const hasBlockingRejection = (validation.expertReviews || []).some((r) =>
    ["reject", "major_revision_required"].includes(r.recommendation)
  );

  const computedMap = {
    requirements_documented: {
      status: hasTraceability ? "passed" : "pending",
      reason: hasTraceability ? "Requirement traceability entries exist." : "Add problem-to-solution traceability items.",
    },
    validation_criteria_defined: {
      status: hasCriteria ? "passed" : "pending",
      reason: hasCriteria ? "Success criteria or hypotheses defined." : "Define measurable success criteria or hypotheses.",
    },
    experiments_completed: {
      status: hasCompletedExp ? "passed" : "pending",
      reason: hasCompletedExp ? "At least one experiment recorded." : "Complete at least one validation experiment.",
    },
    mandatory_evidence_submitted: {
      status: hasEvidence ? "passed" : "pending",
      reason: hasEvidence ? "Supporting evidence attached to experiments." : "Submit experimental evidence.",
    },
    linked_to_solution_version: {
      status: hasVersion ? "passed" : "failed",
      reason: hasVersion ? `Linked to solution v${validation.solutionVersion}.` : "Missing solution version link.",
    },
    limitations_disclosed: {
      status: hasLimitations ? "passed" : "pending",
      reason: hasLimitations ? "Known limitations disclosed." : "Document known solution limitations.",
    },
    expert_review_completed: {
      status: hasExpertReview ? "passed" : "pending",
      reason: hasExpertReview ? "At least one expert review recorded." : "Awaiting authorized expert review.",
    },
    critical_objections_resolved: {
      status: hasExpertReview && !hasBlockingRejection ? "passed" : hasBlockingRejection ? "failed" : "pending",
      reason: hasBlockingRejection
        ? "One or more expert reviews require major revision or rejected the submission."
        : hasExpertReview
          ? "No blocking expert objections."
          : "Pending expert review.",
    },
  };

  return MANDATORY_GATES.map((name) => ({
    name,
    status: computedMap[name].status,
    reason: computedMap[name].reason,
    updatedAt: new Date(),
  }));
}

/**
 * Deterministic multi-dimensional evidence-based validation scoring.
 * Never uses Gemini to generate numerical scores; discloses missing data.
 */
export function computeValidationScore(validation, hypotheses = [], experiments = []) {
  const gates = evaluateValidationGates(validation, hypotheses, experiments);
  const missingDimensions = [];

  // 1. Problem alignment (15%)
  const trace = validation.traceabilityMatrix || [];
  let problemAlignment = null;
  if (trace.length > 0) {
    const scoreMap = {
      not_addressed: 0,
      partially_addressed: 0.4,
      addressed_unverified: 0.6,
      supported_by_evidence: 0.85,
      verified_by_reviewer: 1,
    };
    const avg = trace.reduce((s, t) => s + (scoreMap[t.status] ?? 0), 0) / trace.length;
    problemAlignment = Math.round(avg * 100);
  } else {
    missingDimensions.push("problemAlignment");
  }

  // 2. Evidence completeness (15%)
  const totalEvidence = experiments.reduce((s, e) => s + (e.evidence?.length || 0), 0);
  const evidenceCompleteness =
    experiments.length === 0
      ? null
      : Math.min(100, Math.round((totalEvidence / Math.max(1, experiments.length)) * 100));
  if (evidenceCompleteness === null) missingDimensions.push("evidenceCompleteness");

  // 3. Experimental methodology (20%)
  let experimentalMethodology = null;
  if (experiments.length > 0) {
    let pts = 0;
    for (const e of experiments) {
      let ep = 0;
      if (e.methodology) ep += 35;
      if ((e.controlledVariables || []).length > 0) ep += 25;
      if (e.environment) ep += 20;
      if (e.limitations) ep += 20;
      pts += ep;
    }
    experimentalMethodology = Math.round(pts / experiments.length);
  } else {
    missingDimensions.push("experimentalMethodology");
  }

  // 4. Measured performance (20%)
  const allMetrics = experiments.flatMap((e) => e.metrics || []);
  let measuredPerformance = null;
  if (allMetrics.length > 0) {
    const valid = allMetrics.filter((m) => m.comparisonResult?.valid);
    if (valid.length > 0) {
      const improved = valid.filter((m) => (m.comparisonResult?.improvementPercent ?? 0) > 0).length;
      measuredPerformance = Math.round((improved / valid.length) * 100);
    } else {
      measuredPerformance = 50;
    }
  } else {
    missingDimensions.push("measuredPerformance");
  }

  // 5. Reproducibility (15%)
  const reproMap = {
    not_assessed: null,
    documentation_incomplete: 30,
    ready_for_reproduction: 70,
    reproduction_attempted: 75,
    partially_reproduced: 85,
    successfully_reproduced: 100,
    reproduction_unsuccessful: 40,
  };
  const reproducibility = reproMap[validation.reproducibility?.status] ?? null;
  if (reproducibility === null) missingDimensions.push("reproducibility");

  // 6. Expert review (15%)
  const reviews = validation.expertReviews || [];
  let expertReview = null;
  if (reviews.length > 0) {
    const recMap = {
      accept: 100,
      accept_minor_revisions: 80,
      inconclusive: 50,
      major_revision_required: 35,
      reject: 10,
    };
    expertReview = Math.round(
      reviews.reduce((s, r) => s + (recMap[r.recommendation] ?? 50), 0) / reviews.length
    );
  } else {
    missingDimensions.push("expertReview");
  }

  const dimensionScores = {
    problemAlignment,
    evidenceCompleteness,
    experimentalMethodology,
    measuredPerformance,
    reproducibility,
    expertReview,
  };

  // Compute overall score ONLY when all required dimensions have data (no silent redistribution)
  let overallScore = null;
  if (missingDimensions.length === 0) {
    overallScore = Math.round(
      problemAlignment * VALIDATION_WEIGHTS.problemAlignment +
        evidenceCompleteness * VALIDATION_WEIGHTS.evidenceCompleteness +
        experimentalMethodology * VALIDATION_WEIGHTS.experimentalMethodology +
        measuredPerformance * VALIDATION_WEIGHTS.measuredPerformance +
        reproducibility * VALIDATION_WEIGHTS.reproducibility +
        expertReview * VALIDATION_WEIGHTS.expertReview
    );
  }

  const allGatesPassed = gates.every(
    (g) => g.status === "passed" || g.status === "not_applicable"
  );

  // Surface reviewer disagreements explicitly
  const uniqueRecs = [...new Set(reviews.map((r) => r.recommendation))];
  const reviewerDisagreement = uniqueRecs.length > 1;

  return {
    algorithmVersion: VALIDATION_ALGORITHM_VERSION,
    overallScore,
    interpretation: interpretValidationScore(overallScore),
    dimensionScores,
    weightsUsed: VALIDATION_WEIGHTS,
    missingDimensions,
    gates,
    allGatesPassed,
    reviewerDisagreement,
    uniqueRecommendations: uniqueRecs,
    disclaimer:
      "Weights and thresholds are configurable initial defaults. Final validation always requires authorized human approval.",
    computedAt: new Date(),
  };
}

/**
 * Structured final validation report builder (JSON ready for UI or PDF export).
 */
export function buildValidationReport(validation, hypotheses = [], experiments = [], project = null) {
  return {
    reportGeneratedAt: new Date(),
    algorithmVersion: VALIDATION_ALGORITHM_VERSION,
    projectTitle: project?.projectName || "Project",
    solutionVersion: validation.solutionVersion,
    validationStatus: validation.status,
    operatingScope: validation.operatingScope || "Not specified",
    problemStatement: validation.problemStatementSnapshot || "Not documented",
    successCriteria: validation.successCriteria || [],
    traceabilityMatrix: validation.traceabilityMatrix || [],
    hypotheses: hypotheses.map((h) => ({
      title: h.title,
      statement: h.statement,
      definedTiming: h.definedTiming,
      successThreshold: h.successThreshold,
      version: h.version,
    })),
    experiments: experiments.map((e) => ({
      title: e.title,
      type: e.experimentType,
      status: e.status,
      trialStatistics: e.trialStatistics,
      metrics: e.metrics,
      evidenceCount: e.evidence?.length || 0,
      limitations: e.limitations,
    })),
    claims: validation.claims || [],
    reproducibility: validation.reproducibility,
    expertReviews: validation.expertReviews || [],
    assessment: validation.assessmentSnapshot,
    limitations: validation.limitations || [],
    aiObservationsDisclaimer:
      "Any AI-generated notes are clearly marked drafts and excluded from official validation decisions.",
  };
}
