import { RESEARCH_AI_CACHE_TTL_MS } from "../config/research.config.js";
import { AICache } from "../models/ai-cache.models.js";
import { generateGeminiJson, recordAICacheHit } from "./gemini.service.js";
import { sha256Hex } from "./research-stats.service.js";

const INTERPRETATION_SCHEMA = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    observedDifferences: { type: "ARRAY", items: { type: "STRING" } },
    limitations: { type: "ARRAY", items: { type: "STRING" } },
    suggestedNextExperiments: { type: "ARRAY", items: { type: "STRING" } },
    abstractDraft: { type: "STRING" },
  },
  required: ["summary", "observedDifferences", "limitations", "suggestedNextExperiments", "abstractDraft"],
};

/**
 * Optional Gemini-assisted research interpretation using ONLY aggregated results.
 * Never fabricates metrics, p-values, or citations.
 */
export async function generateResearchInterpretationWithAI(study, runs = [], { userId = null } = {}) {
  const compact = {
    title: study.title,
    researchQuestions: (study.researchQuestions || []).map((q) => ({
      code: q.code,
      question: q.question,
      primaryMetric: q.primaryMetric,
    })),
    experimentRuns: runs.slice(0, 12).map((r) => ({
      rq: r.researchQuestionCode,
      algorithm: r.algorithmName,
      isBaseline: r.isBaseline,
      benchmarkType: r.benchmarkType,
      metrics: r.metrics,
    })),
  };

  const cacheKey = `research_ai:${String(study._id)}:${sha256Hex(compact)}`;
  const cached = await AICache.findOne({ cacheKey, expiresAt: { $gt: new Date() } }).lean();
  if (cached?.payload) {
    await recordAICacheHit({ feature: "research_interpretation", userId });
    return { ok: true, cached: true, interpretation: cached.payload };
  }

  const aiRes = await generateGeminiJson({
    feature: "research_interpretation",
    userId,
    dedupeKey: cacheKey,
    systemInstruction:
      "Interpret these aggregated experimental benchmark results for an IEEE paper draft. " +
      "NEVER invent metrics, citations, p-values, or claim hypotheses are proven. " +
      "Acknowledge negative results and missing evidence transparently.",
    prompt: JSON.stringify(compact),
    responseSchema: INTERPRETATION_SCHEMA,
    maxOutputTokens: 700,
    temperature: 0.15,
  });

  if (!aiRes.ok || !aiRes.data) {
    return {
      ok: false,
      reason: aiRes.reason || "ai_unavailable",
      message: aiRes.message || "AI research interpretation is unavailable.",
    };
  }

  const interpretation = {
    ...aiRes.data,
    model: aiRes.model,
    generatedAt: new Date(),
    disclaimer: "AI-generated draft interpretation — requires researcher review and verification.",
  };

  await AICache.findOneAndUpdate(
    { cacheKey },
    {
      $set: {
        cacheKey,
        feature: "research_interpretation",
        model: aiRes.model,
        payload: interpretation,
        expiresAt: new Date(Date.now() + RESEARCH_AI_CACHE_TTL_MS),
      },
    },
    { upsert: true }
  ).catch(() => {});

  return { ok: true, cached: false, interpretation };
}
