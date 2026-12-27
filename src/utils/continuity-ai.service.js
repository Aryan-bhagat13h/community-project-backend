import crypto from "crypto";
import { AICache } from "../models/ai-cache.models.js";
import { generateGeminiJson, recordAICacheHit } from "./gemini.service.js";

const HANDOVER_AI_SCHEMA = {
  type: "OBJECT",
  properties: {
    projectSummary: { type: "STRING" },
    completedWork: { type: "ARRAY", items: { type: "STRING" } },
    remainingWork: { type: "ARRAY", items: { type: "STRING" } },
    knownLimitations: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          description: { type: "STRING" },
          sourceReference: { type: "STRING" },
        },
        required: ["description"],
      },
    },
    suggestedNextSteps: { type: "ARRAY", items: { type: "STRING" } },
    missingInformation: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: [
    "projectSummary",
    "completedWork",
    "remainingWork",
    "knownLimitations",
    "suggestedNextSteps",
    "missingInformation",
  ],
};

function hashValue(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

/**
 * Optional Gemini-assisted handover summarization.
 * Uses centralized Stage 1 Gemini client with content-hash caching.
 */
export async function generateAIHandoverSummary(handoverDoc, { userId = null } = {}) {
  if (!handoverDoc?._id) return { ok: false, reason: "missing_handover" };

  const compact = {
    title: handoverDoc.projectOverview?.title,
    problemStatement: String(handoverDoc.projectOverview?.problemStatement || "").slice(0, 400),
    objectives: (handoverDoc.objectives || []).slice(0, 5),
    technologyStack: (handoverDoc.technologyStack || []).slice(0, 10),
    completedModules: (handoverDoc.completedModules || []).slice(0, 10),
    incompleteModules: (handoverDoc.incompleteModules || []).slice(0, 10),
    knownIssues: (handoverDoc.knownIssues || []).slice(0, 8),
    recommendedNextSteps: (handoverDoc.recommendedNextSteps || []).slice(0, 8),
  };

  const cacheKey = `handover_ai:${String(handoverDoc._id)}:${hashValue(compact)}`;
  const cached = await AICache.findOne({
    cacheKey,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (cached?.payload) {
    await recordAICacheHit({ feature: "handover_summary", userId });
    return { ok: true, cached: true, summary: cached.payload };
  }

  const sysInstruction =
    "Summarize this project handover package for an incoming student team. " +
    "Do NOT invent features, credentials, or test metrics not present in the input. " +
    "Highlight missing documentation clearly.";

  const aiRes = await generateGeminiJson({
    feature: "handover_summary",
    userId,
    dedupeKey: cacheKey,
    systemInstruction: sysInstruction,
    prompt: JSON.stringify(compact),
    responseSchema: HANDOVER_AI_SCHEMA,
    maxOutputTokens: 550,
    temperature: 0.15,
  });

  if (!aiRes.ok || !aiRes.data) {
    return {
      ok: false,
      reason: aiRes.reason || "ai_unavailable",
      message: aiRes.message || "AI handover summarization is unavailable.",
    };
  }

  const summary = {
    ...aiRes.data,
    model: aiRes.model,
    generatedAt: new Date(),
    confirmedByTeam: false,
  };

  await AICache.findOneAndUpdate(
    { cacheKey },
    {
      $set: {
        cacheKey,
        feature: "handover_summary",
        model: aiRes.model,
        payload: summary,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    },
    { upsert: true }
  ).catch(() => {});

  return { ok: true, cached: false, summary };
}
