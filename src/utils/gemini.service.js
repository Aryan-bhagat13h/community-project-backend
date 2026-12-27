import mongoose from "mongoose";
import { AIUsageLog } from "../models/ai-usage-log.models.js";

const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-lite";
const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";
const DEFAULT_EMBEDDING_DIM = 768;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_INPUT_CHARS = 16000;
const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_USER_DAILY_LIMIT = 25;
const DEFAULT_GLOBAL_DAILY_LIMIT = 500;
const DEFAULT_DAILY_BUDGET_USD = 1.0;

// Approximate USD per 1M tokens (official Gemini API standard tier rates)
const DEFAULT_MODEL_PRICING_PER_1M = {
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4, cached: 0.01 },
  "gemini-2.5-flash": { input: 0.3, output: 2.5, cached: 0.03 },
  "gemini-2.0-flash-lite": { input: 0.075, output: 0.3, cached: 0.01875 },
  "gemini-2.0-flash": { input: 0.1, output: 0.4, cached: 0.025 },
  "gemini-embedding-001": { input: 0.15, output: 0, cached: 0 },
};

const inFlightRequests = new Map();
const dailyCounterState = {
  dateKey: "",
  globalCount: 0,
  estimatedCostUsd: 0,
  userCounts: new Map(),
};

function getUtcDateKey() {
  return new Date().toISOString().slice(0, 10);
}

function syncDailyCounters() {
  const today = getUtcDateKey();
  if (dailyCounterState.dateKey !== today) {
    dailyCounterState.dateKey = today;
    dailyCounterState.globalCount = 0;
    dailyCounterState.estimatedCostUsd = 0;
    dailyCounterState.userCounts.clear();
  }
}

function parsePositiveNumber(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseNonNegativeNumber(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function getGeminiConfig(feature = "general") {
  const isEmbeddingFeature =
    feature === "problem_embedding" ||
    feature === "query_embedding" ||
    feature === "embedding";

  const featureEnvKey =
    feature === "problem_recommendation"
      ? "GEMINI_RECOMMENDATION_MODEL"
      : feature === "problem_verification"
        ? "GEMINI_VERIFICATION_MODEL"
        : feature === "problem_classification"
          ? "GEMINI_CLASSIFICATION_MODEL"
          : isEmbeddingFeature
            ? "GEMINI_EMBEDDING_MODEL"
            : null;

  const model = isEmbeddingFeature
    ? process.env.GEMINI_EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL
    : (featureEnvKey && process.env[featureEnvKey]?.trim()) ||
      process.env.GEMINI_MODEL?.trim() ||
      DEFAULT_GEMINI_MODEL;

  const embeddingDimensions = Math.min(
    Math.max(
      Math.round(parsePositiveNumber(process.env.GEMINI_EMBEDDING_DIM, DEFAULT_EMBEDDING_DIM)),
      64
    ),
    3072
  );

  return {
    model,
    embeddingDimensions,
    timeoutMs: parsePositiveNumber(process.env.GEMINI_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxInputChars: parsePositiveNumber(process.env.GEMINI_MAX_INPUT_CHARS, DEFAULT_MAX_INPUT_CHARS),
    maxOutputTokens: parsePositiveNumber(
      process.env.GEMINI_MAX_OUTPUT_TOKENS,
      DEFAULT_MAX_OUTPUT_TOKENS
    ),
    maxRetries: Math.min(
      Math.max(Math.round(parsePositiveNumber(process.env.GEMINI_MAX_RETRIES, DEFAULT_MAX_RETRIES)), 1),
      3
    ),
    userDailyLimit: parsePositiveNumber(
      process.env.GEMINI_USER_DAILY_LIMIT,
      DEFAULT_USER_DAILY_LIMIT
    ),
    globalDailyLimit: parsePositiveNumber(
      process.env.GEMINI_GLOBAL_DAILY_LIMIT,
      DEFAULT_GLOBAL_DAILY_LIMIT
    ),
    dailyBudgetUsd: parseNonNegativeNumber(
      process.env.GEMINI_DAILY_BUDGET_USD,
      DEFAULT_DAILY_BUDGET_USD
    ),
  };
}

function getPricingForModel(model) {
  let customPricing = null;
  if (process.env.GEMINI_PRICING_JSON) {
    try {
      customPricing = JSON.parse(process.env.GEMINI_PRICING_JSON);
    } catch {
      customPricing = null;
    }
  }
  const table = {
    ...DEFAULT_MODEL_PRICING_PER_1M,
    ...(customPricing && typeof customPricing === "object" ? customPricing : {}),
  };
  return table[model] || DEFAULT_MODEL_PRICING_PER_1M[DEFAULT_GEMINI_MODEL];
}

export function estimateGeminiCostUsd(model, usage = {}) {
  const pricing = getPricingForModel(model);
  const inputTokens = Math.max(0, Number(usage.inputTokens) || 0);
  const cachedTokens = Math.min(inputTokens, Math.max(0, Number(usage.cachedTokens) || 0));
  const nonCachedInputTokens = Math.max(0, inputTokens - cachedTokens);
  const outputTokens = Math.max(0, Number(usage.outputTokens) || 0);

  const cost =
    (nonCachedInputTokens / 1_000_000) * (pricing.input ?? 0.1) +
    (cachedTokens / 1_000_000) * (pricing.cached ?? 0.01) +
    (outputTokens / 1_000_000) * (pricing.output ?? 0.4);

  return Number(cost.toFixed(8));
}

async function persistUsageLog(entry) {
  if (mongoose.connection.readyState !== 1) return;
  try {
    await AIUsageLog.create(entry);
  } catch {
    // Usage logging must never break primary application flows.
  }
}

export async function recordAICacheHit({ feature = "general", model, userId, durationMs = 0 }) {
  const resolvedModel = model || getGeminiConfig(feature).model;
  await persistUsageLog({
    feature,
    model: resolvedModel,
    ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    durationMs: Math.max(0, Math.round(durationMs)),
    estimatedCostUsd: 0,
    cacheHit: true,
    success: true,
  });
}

function checkUsageBudget({ userId, config }) {
  syncDailyCounters();

  if (
    config.dailyBudgetUsd > 0 &&
    dailyCounterState.estimatedCostUsd >= config.dailyBudgetUsd
  ) {
    return {
      ok: false,
      reason: "daily_budget_exceeded",
      message: "Daily AI usage budget has been reached. Please try again tomorrow.",
    };
  }

  if (dailyCounterState.globalCount >= config.globalDailyLimit) {
    return {
      ok: false,
      reason: "global_limit_exceeded",
      message: "Daily platform AI request limit reached. Please try again tomorrow.",
    };
  }

  if (userId) {
    const uid = String(userId);
    const userCount = dailyCounterState.userCounts.get(uid) || 0;
    if (userCount >= config.userDailyLimit) {
      return {
        ok: false,
        reason: "user_limit_exceeded",
        message: "You have reached your daily AI request limit. Please try again tomorrow.",
      };
    }
  }

  return { ok: true };
}

function incrementDailyCounters({ userId, estimatedCostUsd }) {
  syncDailyCounters();
  dailyCounterState.globalCount += 1;
  dailyCounterState.estimatedCostUsd += Math.max(0, Number(estimatedCostUsd) || 0);
  if (userId) {
    const uid = String(userId);
    dailyCounterState.userCounts.set(uid, (dailyCounterState.userCounts.get(uid) || 0) + 1);
  }
}

export function resetDailyAIUsageCountersForTests() {
  dailyCounterState.dateKey = "";
  dailyCounterState.globalCount = 0;
  dailyCounterState.estimatedCostUsd = 0;
  dailyCounterState.userCounts.clear();
  inFlightRequests.clear();
}

/**
 * Centralized Gemini generateContent JSON client.
 * Handles model selection, input/output bounds, retries, usage/cost tracking,
 * daily limits, and in-flight deduplication. Never logs or exposes GEMINI_API_KEY.
 */
export async function generateGeminiJson({
  feature = "general",
  userId = null,
  dedupeKey = null,
  systemInstruction,
  prompt,
  responseSchema,
  timeoutMs,
  maxOutputTokens,
  temperature = 0.2,
}) {
  const execute = async () => {
    const startedAt = Date.now();
    const config = getGeminiConfig(feature);
    const model = config.model;
    const effectiveTimeout = timeoutMs ?? config.timeoutMs;
    const effectiveMaxOutputTokens = maxOutputTokens ?? config.maxOutputTokens;

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return {
        ok: false,
        reason: "missing_api_key",
        message: "Gemini API key is not configured on the server.",
      };
    }

    const promptStr = String(prompt ?? "");
    const sysStr = String(systemInstruction ?? "");
    if (promptStr.length + sysStr.length > config.maxInputChars) {
      await persistUsageLog({
        feature,
        model,
        ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
        durationMs: Date.now() - startedAt,
        cacheHit: false,
        success: false,
        errorReason: "input_too_large",
      });
      return {
        ok: false,
        reason: "input_too_large",
        message: "AI request context exceeded the configured maximum size.",
      };
    }

    const budgetCheck = checkUsageBudget({ userId, config });
    if (!budgetCheck.ok) {
      await persistUsageLog({
        feature,
        model,
        ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
        durationMs: Date.now() - startedAt,
        cacheHit: false,
        success: false,
        errorReason: budgetCheck.reason,
      });
      return budgetCheck;
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const body = {
        contents: [
          {
            role: "user",
            parts: [{ text: promptStr }],
          },
        ],
        generationConfig: {
          temperature,
          maxOutputTokens: effectiveMaxOutputTokens,
          responseMimeType: "application/json",
          ...(responseSchema ? { responseSchema } : {}),
        },
        ...(sysStr
          ? {
              systemInstruction: {
                parts: [{ text: sysStr }],
              },
            }
          : {}),
      };

      let res;
      for (let attempt = 0; attempt < config.maxRetries; attempt++) {
        res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (res.status < 500 || attempt === config.maxRetries - 1) break;
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }

      const durationMs = Date.now() - startedAt;

      if (res.status === 429) {
        incrementDailyCounters({ userId, estimatedCostUsd: 0 });
        await persistUsageLog({
          feature,
          model,
          ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
          durationMs,
          cacheHit: false,
          success: false,
          errorReason: "rate_limited",
        });
        return {
          ok: false,
          reason: "rate_limited",
          message: "AI service is currently rate-limited. Please try again shortly.",
        };
      }

      if (!res.ok) {
        incrementDailyCounters({ userId, estimatedCostUsd: 0 });
        await persistUsageLog({
          feature,
          model,
          ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
          durationMs,
          cacheHit: false,
          success: false,
          errorReason: `upstream_${res.status}`,
        });
        return {
          ok: false,
          reason: "upstream_error",
          message: `AI service returned status ${res.status}.`,
        };
      }

      const payload = await res.json();
      const usageMeta = payload?.usageMetadata || {};
      const inputTokens = Math.max(0, Number(usageMeta.promptTokenCount) || 0);
      const outputTokens = Math.max(0, Number(usageMeta.candidatesTokenCount) || 0);
      const cachedTokens = Math.max(0, Number(usageMeta.cachedContentTokenCount) || 0);
      const totalTokens = Math.max(
        inputTokens + outputTokens,
        Number(usageMeta.totalTokenCount) || 0
      );
      const estimatedCostUsd = estimateGeminiCostUsd(model, {
        inputTokens,
        outputTokens,
        cachedTokens,
      });

      const rawText = payload?.candidates?.[0]?.content?.parts
        ?.map((p) => p?.text || "")
        .join("")
        .trim();

      if (!rawText) {
        incrementDailyCounters({ userId, estimatedCostUsd });
        await persistUsageLog({
          feature,
          model,
          ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
          inputTokens,
          outputTokens,
          totalTokens,
          cachedTokens,
          durationMs,
          estimatedCostUsd,
          cacheHit: false,
          success: false,
          errorReason: "empty_response",
        });
        return {
          ok: false,
          reason: "empty_response",
          message: "AI service returned an empty response.",
        };
      }

      const cleaned = rawText
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();

      let parsed;
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        incrementDailyCounters({ userId, estimatedCostUsd });
        await persistUsageLog({
          feature,
          model,
          ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
          inputTokens,
          outputTokens,
          totalTokens,
          cachedTokens,
          durationMs,
          estimatedCostUsd,
          cacheHit: false,
          success: false,
          errorReason: "invalid_json",
        });
        return {
          ok: false,
          reason: "invalid_json",
          message: "AI service returned malformed JSON.",
        };
      }

      incrementDailyCounters({ userId, estimatedCostUsd });
      await persistUsageLog({
        feature,
        model,
        ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
        inputTokens,
        outputTokens,
        totalTokens,
        cachedTokens,
        durationMs,
        estimatedCostUsd,
        cacheHit: false,
        success: true,
      });

      return {
        ok: true,
        model,
        data: parsed,
        usage: {
          inputTokens,
          outputTokens,
          totalTokens,
          cachedTokens,
          estimatedCostUsd,
          durationMs,
        },
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const reason = err?.name === "AbortError" ? "timeout" : "network_error";
      await persistUsageLog({
        feature,
        model,
        ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
        durationMs,
        cacheHit: false,
        success: false,
        errorReason: reason,
      });
      return {
        ok: false,
        reason,
        message:
          reason === "timeout"
            ? "AI request timed out."
            : "Unable to reach the AI service.",
      };
    } finally {
      clearTimeout(timer);
    }
  };

  if (!dedupeKey) {
    return execute();
  }

  if (inFlightRequests.has(dedupeKey)) {
    return inFlightRequests.get(dedupeKey);
  }

  const promise = execute().finally(() => {
    inFlightRequests.delete(dedupeKey);
  });
  inFlightRequests.set(dedupeKey, promise);
  return promise;
}

export async function getAIUsageStats({ days = 7 } = {}) {
  const safeDays = Math.min(Math.max(parseInt(days, 10) || 7, 1), 90);
  const since = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
  const config = getGeminiConfig();

  const [totalsAgg, byFeatureAgg, byModelAgg] = await Promise.all([
    AIUsageLog.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: null,
          totalRequests: { $sum: 1 },
          successfulRequests: { $sum: { $cond: ["$success", 1, 0] } },
          failedRequests: { $sum: { $cond: ["$success", 0, 1] } },
          cacheHits: { $sum: { $cond: ["$cacheHit", 1, 0] } },
          inputTokens: { $sum: "$inputTokens" },
          outputTokens: { $sum: "$outputTokens" },
          totalTokens: { $sum: "$totalTokens" },
          cachedTokens: { $sum: "$cachedTokens" },
          estimatedCostUsd: { $sum: "$estimatedCostUsd" },
          avgDurationMs: { $avg: "$durationMs" },
        },
      },
    ]),
    AIUsageLog.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: "$feature",
          requests: { $sum: 1 },
          cacheHits: { $sum: { $cond: ["$cacheHit", 1, 0] } },
          totalTokens: { $sum: "$totalTokens" },
          estimatedCostUsd: { $sum: "$estimatedCostUsd" },
        },
      },
      { $sort: { requests: -1 } },
    ]),
    AIUsageLog.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: "$model",
          requests: { $sum: 1 },
          totalTokens: { $sum: "$totalTokens" },
          estimatedCostUsd: { $sum: "$estimatedCostUsd" },
        },
      },
      { $sort: { requests: -1 } },
    ]),
  ]);

  const totals = totalsAgg[0] || {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    cacheHits: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    estimatedCostUsd: 0,
    avgDurationMs: 0,
  };
  delete totals._id;

  const cacheHitRate =
    totals.totalRequests > 0
      ? Number(((totals.cacheHits / totals.totalRequests) * 100).toFixed(2))
      : 0;

  syncDailyCounters();

  return {
    windowDays: safeDays,
    activeModel: config.model,
    limits: {
      userDailyLimit: config.userDailyLimit,
      globalDailyLimit: config.globalDailyLimit,
      dailyBudgetUsd: config.dailyBudgetUsd,
      todayGlobalCount: dailyCounterState.globalCount,
      todayEstimatedCostUsd: Number(dailyCounterState.estimatedCostUsd.toFixed(6)),
    },
    totals: {
      ...totals,
      estimatedCostUsd: Number((totals.estimatedCostUsd || 0).toFixed(6)),
      avgDurationMs: Math.round(totals.avgDurationMs || 0),
      cacheHitRatePercent: cacheHitRate,
    },
    byFeature: byFeatureAgg.map((f) => ({
      feature: f._id,
      requests: f.requests,
      cacheHits: f.cacheHits,
      totalTokens: f.totalTokens,
      estimatedCostUsd: Number((f.estimatedCostUsd || 0).toFixed(6)),
    })),
    byModel: byModelAgg.map((m) => ({
      model: m._id,
      requests: m.requests,
      totalTokens: m.totalTokens,
      estimatedCostUsd: Number((m.estimatedCostUsd || 0).toFixed(6)),
    })),
  };
}

export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(-1, Math.min(1, sim));
}

/**
 * Centralized Gemini embedContent REST API client.
 * Uses Matryoshka outputDimensionality (default 768) for compact storage and fast cosine math.
 * Tracks token estimates, cost, daily limits, and deduplicates concurrent requests.
 */
export async function generateGeminiEmbedding({
  feature = "problem_embedding",
  userId = null,
  dedupeKey = null,
  text,
  taskType = "SEMANTIC_SIMILARITY",
  outputDimensionality,
  timeoutMs,
}) {
  const execute = async () => {
    const startedAt = Date.now();
    const config = getGeminiConfig(feature);
    const model = config.model;
    const dims = outputDimensionality || config.embeddingDimensions;
    const effectiveTimeout = timeoutMs ?? config.timeoutMs;

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return {
        ok: false,
        reason: "missing_api_key",
        message: "Gemini API key is not configured on the server.",
      };
    }

    const cleanText = String(text ?? "").trim();
    if (!cleanText) {
      return {
        ok: false,
        reason: "empty_text",
        message: "Embedding input text cannot be empty.",
      };
    }

    const boundedText =
      cleanText.length > config.maxInputChars
        ? cleanText.slice(0, config.maxInputChars)
        : cleanText;

    const budgetCheck = checkUsageBudget({ userId, config });
    if (!budgetCheck.ok) {
      await persistUsageLog({
        feature,
        model,
        ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
        durationMs: Date.now() - startedAt,
        cacheHit: false,
        success: false,
        errorReason: budgetCheck.reason,
      });
      return budgetCheck;
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:embedContent`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const body = {
        content: {
          parts: [{ text: boundedText }],
        },
        ...(taskType ? { taskType } : {}),
        ...(dims ? { outputDimensionality: dims } : {}),
      };

      let res;
      for (let attempt = 0; attempt < config.maxRetries; attempt++) {
        res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (res.status < 500 || attempt === config.maxRetries - 1) break;
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }

      const durationMs = Date.now() - startedAt;

      if (res.status === 429) {
        incrementDailyCounters({ userId, estimatedCostUsd: 0 });
        await persistUsageLog({
          feature,
          model,
          ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
          durationMs,
          cacheHit: false,
          success: false,
          errorReason: "rate_limited",
        });
        return {
          ok: false,
          reason: "rate_limited",
          message: "AI embedding service is currently rate-limited.",
        };
      }

      if (!res.ok) {
        incrementDailyCounters({ userId, estimatedCostUsd: 0 });
        await persistUsageLog({
          feature,
          model,
          ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
          durationMs,
          cacheHit: false,
          success: false,
          errorReason: `upstream_${res.status}`,
        });
        return {
          ok: false,
          reason: "upstream_error",
          message: `AI embedding service returned status ${res.status}.`,
        };
      }

      const payload = await res.json();
      const values = payload?.embedding?.values;
      if (!Array.isArray(values) || values.length === 0) {
        await persistUsageLog({
          feature,
          model,
          ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
          durationMs,
          cacheHit: false,
          success: false,
          errorReason: "empty_embedding",
        });
        return {
          ok: false,
          reason: "empty_embedding",
          message: "AI embedding service returned an empty vector.",
        };
      }

      const inputTokens =
        Number(payload?.usageMetadata?.promptTokenCount) ||
        Math.max(1, Math.ceil(boundedText.length / 4));
      const estimatedCostUsd = estimateGeminiCostUsd(model, {
        inputTokens,
        outputTokens: 0,
        cachedTokens: 0,
      });

      incrementDailyCounters({ userId, estimatedCostUsd });
      await persistUsageLog({
        feature,
        model,
        ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
        inputTokens,
        outputTokens: 0,
        totalTokens: inputTokens,
        cachedTokens: 0,
        durationMs,
        estimatedCostUsd,
        cacheHit: false,
        success: true,
      });

      return {
        ok: true,
        model,
        dimensions: values.length,
        embedding: values,
        usage: {
          inputTokens,
          estimatedCostUsd,
          durationMs,
        },
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const reason = err?.name === "AbortError" ? "timeout" : "network_error";
      await persistUsageLog({
        feature,
        model,
        ...(userId && mongoose.isValidObjectId(userId) ? { user: userId } : {}),
        durationMs,
        cacheHit: false,
        success: false,
        errorReason: reason,
      });
      return {
        ok: false,
        reason,
        message:
          reason === "timeout"
            ? "AI embedding request timed out."
            : "Unable to reach the AI embedding service.",
      };
    } finally {
      clearTimeout(timer);
    }
  };

  if (!dedupeKey) {
    return execute();
  }
  if (inFlightRequests.has(dedupeKey)) {
    return inFlightRequests.get(dedupeKey);
  }
  const promise = execute().finally(() => {
    inFlightRequests.delete(dedupeKey);
  });
  inFlightRequests.set(dedupeKey, promise);
  return promise;
}
