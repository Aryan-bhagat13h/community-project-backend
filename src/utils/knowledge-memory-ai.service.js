import {
  FAILURE_CATEGORIES,
  KNOWLEDGE_MEMORY_LIMITS,
} from "../config/knowledge-memory.config.js";
import { AICache } from "../models/ai-cache.models.js";
import { generateGeminiJson, recordAICacheHit } from "./gemini.service.js";
import { computeAttemptContentHash } from "./knowledge-memory.service.js";

const FAILURE_ANALYSIS_SCHEMA = {
  type: "OBJECT",
  properties: {
    observedFindings: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          finding: { type: "STRING" },
          evidenceReference: { type: "STRING" },
        },
        required: ["finding"],
      },
    },
    suggestedFailureCategories: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    hypotheses: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          description: { type: "STRING" },
          status: { type: "STRING" },
        },
        required: ["description"],
      },
    },
    lessons: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    suggestedImprovements: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    missingInformation: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
  },
  required: [
    "observedFindings",
    "suggestedFailureCategories",
    "hypotheses",
    "lessons",
    "suggestedImprovements",
    "missingInformation",
  ],
};

/**
 * Optional Gemini-assisted failure analysis via Stage 1 centralized AI service.
 * Strictly separates observed findings from unverified AI hypotheses and caches by contentHash.
 */
export async function analyzeSolutionAttemptWithAI(attemptDoc, { userId = null } = {}) {
  if (!attemptDoc?._id) {
    return { ok: false, reason: "missing_attempt" };
  }

  const contentHash = computeAttemptContentHash(attemptDoc);
  const cacheKey = `km_ai:${String(attemptDoc._id)}:${contentHash}`;

  const cached = await AICache.findOne({
    cacheKey,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (cached?.payload) {
    await recordAICacheHit({ feature: "failure_analysis", userId });
    return { ok: true, cached: true, analysis: cached.payload };
  }

  const compactInput = {
    attemptTitle: attemptDoc.attemptTitle,
    approachDescription: String(attemptDoc.approachDescription || "").slice(0, 600),
    expectedOutcome: String(attemptDoc.expectedOutcome || "").slice(0, 400),
    actualOutcome: String(attemptDoc.actualOutcome || "").slice(0, 500),
    outcomeStatus: attemptDoc.outcomeStatus,
    experimentalConditions: attemptDoc.experimentalConditions || {},
    failureReasons: (attemptDoc.failureReasons || []).slice(0, 6),
    limitations: (attemptDoc.limitations || []).slice(0, 6),
    measurements: (attemptDoc.measurements || []).slice(0, 8),
    evidenceCount:
      (attemptDoc.evidenceReferences || []).length +
      (attemptDoc.relatedTestReports || []).length,
  };

  const sysInstruction =
    "Analyze this documented solution attempt for SolveSphere. " +
    "Strictly distinguish observed facts (from supplied text/evidence) from unverified hypotheses. " +
    "Do NOT invent measurements, claim causation from correlation, or present hypotheses as confirmed root causes. " +
    `suggestedFailureCategories must only use values from: ${FAILURE_CATEGORIES.join(", ")}. ` +
    "Set every hypothesis status to 'unverified'.";

  const aiRes = await generateGeminiJson({
    feature: "failure_analysis",
    userId,
    dedupeKey: cacheKey,
    systemInstruction: sysInstruction,
    prompt: JSON.stringify(compactInput),
    responseSchema: FAILURE_ANALYSIS_SCHEMA,
    maxOutputTokens: 600,
    temperature: 0.15,
  });

  if (!aiRes.ok || !aiRes.data) {
    return {
      ok: false,
      reason: aiRes.reason || "ai_unavailable",
      message: aiRes.message || "AI failure analysis is currently unavailable.",
    };
  }

  const raw = aiRes.data;
  const analysis = {
    observedFindings: Array.isArray(raw.observedFindings)
      ? raw.observedFindings.slice(0, 6)
      : [],
    suggestedFailureCategories: Array.isArray(raw.suggestedFailureCategories)
      ? [...new Set(raw.suggestedFailureCategories.filter((c) => FAILURE_CATEGORIES.includes(c)))]
      : [],
    hypotheses: Array.isArray(raw.hypotheses)
      ? raw.hypotheses.slice(0, 6).map((h) => ({
          description: String(h?.description || "").trim(),
          status: "unverified",
        }))
      : [],
    lessons: Array.isArray(raw.lessons)
      ? raw.lessons.map((l) => String(l || "").trim()).filter(Boolean).slice(0, 6)
      : [],
    suggestedImprovements: Array.isArray(raw.suggestedImprovements)
      ? raw.suggestedImprovements.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 6)
      : [],
    missingInformation: Array.isArray(raw.missingInformation)
      ? raw.missingInformation.map((m) => String(m || "").trim()).filter(Boolean).slice(0, 6)
      : [],
    model: aiRes.model,
    contentHash,
    analyzedAt: new Date(),
    confirmedByUser: false,
  };

  await AICache.findOneAndUpdate(
    { cacheKey },
    {
      $set: {
        cacheKey,
        feature: "failure_analysis",
        model: aiRes.model,
        payload: analysis,
        expiresAt: new Date(Date.now() + KNOWLEDGE_MEMORY_LIMITS.aiCacheTtlMs),
      },
    },
    { upsert: true }
  ).catch(() => {});

  return { ok: true, cached: false, analysis };
}
