import crypto from "crypto";
import mongoose from "mongoose";
import { AICache } from "../models/ai-cache.models.js";
import { Problem } from "../models/problem.models.js";
import { ProblemEmbedding } from "../models/problem-embedding.models.js";
import { ProblemRelationship } from "../models/problem-relationship.models.js";
import {
  cosineSimilarity,
  generateGeminiEmbedding,
  generateGeminiJson,
  getGeminiConfig,
  recordAICacheHit,
} from "./gemini.service.js";

export const SCORING_VERSION = "v1.0";
export const CONTENT_VERSION = "v1";

const QUERY_CACHE_TTL_MS = 30 * 60 * 1000;
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const DUPLICATE_CACHE_TTL_MS = 15 * 60 * 1000;
const CLASSIFICATION_CACHE_TTL_MS = 60 * 60 * 1000;

const VALID_CATEGORIES = [
  "agriculture",
  "healthcare",
  "education",
  "environment",
  "water",
  "sanitation",
  "waste_management",
  "transportation",
  "infrastructure",
  "energy",
  "public_safety",
  "governance",
  "technology",
  "employment",
  "finance",
  "social_welfare",
  "housing",
  "tourism",
  "disaster_management",
  "other",
];

const CATEGORY_TAXONOMY = {
  agriculture: {
    keywords: ["crop", "farm", "farmer", "soil", "irrigation", "harvest", "pest", "livestock", "seed"],
    departments: ["Agriculture", "Computer Engineering", "Electronics Engineering"],
    skills: ["IoT", "Machine Learning", "Data Analysis", "Sensor Integration"],
    technologies: ["Computer Vision", "Soil Sensors", "Drone Imaging", "Python"],
    tags: ["agriculture", "crop_management", "precision_farming"],
  },
  water: {
    keywords: ["water", "pipeline", "leak", "leakage", "drainage", "borewell", "tank", "drinking", "canal", "flood"],
    departments: ["Civil Engineering", "Environmental Engineering", "Computer Engineering"],
    skills: ["Hydrology", "IoT", "Pipeline Monitoring", "Data Analytics"],
    technologies: ["Flow Sensors", "MQTT", "GIS", "ESP32"],
    tags: ["water_conservation", "pipeline_monitoring", "smart_water"],
  },
  sanitation: {
    keywords: ["sewage", "toilet", "sanitation", "hygiene", "drain", "wastewater", "sludge"],
    departments: ["Civil Engineering", "Environmental Engineering", "Chemical Engineering"],
    skills: ["Wastewater Treatment", "Public Health", "Sensor Monitoring"],
    technologies: ["Water Quality Sensors", "IoT", "Bioremediation"],
    tags: ["sanitation", "public_hygiene", "wastewater"],
  },
  waste_management: {
    keywords: ["waste", "garbage", "trash", "plastic", "compost", "landfill", "recycling", "segregation"],
    departments: ["Environmental Engineering", "Mechanical Engineering", "Computer Engineering"],
    skills: ["Waste Segregation", "Automation", "Computer Vision", "Logistics"],
    technologies: ["Ultrasonic Sensors", "Machine Learning", "Route Optimization"],
    tags: ["waste_management", "recycling", "smart_bins"],
  },
  healthcare: {
    keywords: ["hospital", "patient", "disease", "clinic", "medicine", "health", "ambulance", "diagnosis", "blood"],
    departments: ["Biomedical Engineering", "Computer Engineering", "Public Health"],
    skills: ["Health Informatics", "Machine Learning", "Mobile App Development"],
    technologies: ["FHIR", "React", "Python", "Wearable Sensors"],
    tags: ["healthcare", "diagnostics", "patient_care"],
  },
  energy: {
    keywords: ["power", "electricity", "solar", "grid", "battery", "outage", "streetlight", "renewable", "energy"],
    departments: ["Electrical Engineering", "Electronics Engineering", "Mechanical Engineering"],
    skills: ["Power Systems", "Embedded Systems", "Energy Optimization"],
    technologies: ["Solar PV", "Smart Meters", "IoT", "Microcontrollers"],
    tags: ["renewable_energy", "smart_grid", "energy_efficiency"],
  },
  transportation: {
    keywords: ["traffic", "bus", "road", "parking", "commute", "vehicle", "accident", "signal", "transport"],
    departments: ["Civil Engineering", "Computer Engineering", "Mechanical Engineering"],
    skills: ["Traffic Engineering", "Computer Vision", "Route Optimization"],
    technologies: ["GPS", "OpenCV", "GIS", "Real-Time Telemetry"],
    tags: ["transportation", "smart_mobility", "traffic_management"],
  },
  infrastructure: {
    keywords: ["bridge", "building", "pothole", "construction", "campus", "street", "housing", "pipe", "facility"],
    departments: ["Civil Engineering", "Mechanical Engineering", "Computer Engineering"],
    skills: ["Structural Analysis", "GIS", "Predictive Maintenance"],
    technologies: ["Vibration Sensors", "CAD", "Mobile Reporting"],
    tags: ["infrastructure", "urban_planning", "maintenance"],
  },
  education: {
    keywords: ["school", "student", "classroom", "teacher", "literacy", "library", "learning", "exam"],
    departments: ["Computer Engineering", "Information Technology", "Education Technology"],
    skills: ["Web Development", "UI/UX Design", "Accessibility"],
    technologies: ["React", "Node.js", "Offline-First Web"],
    tags: ["education", "edtech", "accessibility"],
  },
  environment: {
    keywords: ["pollution", "air", "forest", "tree", "noise", "emission", "climate", "river", "wildlife"],
    departments: ["Environmental Engineering", "Chemical Engineering", "Computer Engineering"],
    skills: ["Environmental Monitoring", "Data Science", "IoT"],
    technologies: ["Air Quality Sensors", "Satellite Imagery", "Python"],
    tags: ["environment", "sustainability", "pollution_monitoring"],
  },
  public_safety: {
    keywords: ["crime", "safety", "fire", "emergency", "cctv", "harassment", "accident", "rescue"],
    departments: ["Computer Engineering", "Electronics Engineering", "Information Technology"],
    skills: ["Alert Systems", "Computer Vision", "Geolocation"],
    technologies: ["WebSockets", "GIS", "Mobile Alerts"],
    tags: ["public_safety", "emergency_response", "monitoring"],
  },
  technology: {
    keywords: ["software", "network", "cyber", "server", "automation", "digital", "portal", "ai", "data"],
    departments: ["Computer Engineering", "Information Technology", "Artificial Intelligence"],
    skills: ["Software Engineering", "Cybersecurity", "Cloud Computing"],
    technologies: ["React", "Node.js", "MongoDB", "REST APIs"],
    tags: ["software", "automation", "digital_infrastructure"],
  },
  disaster_management: {
    keywords: ["cyclone", "earthquake", "landslide", "flood", "relief", "evacuation", "warning"],
    departments: ["Civil Engineering", "Computer Engineering", "Geomatics"],
    skills: ["Early Warning Systems", "GIS", "Mesh Networking"],
    technologies: ["LoRa", "Satellite GIS", "SMS Gateways"],
    tags: ["disaster_management", "early_warning", "resilience"],
  },
};

const CLASSIFICATION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    category: { type: "STRING" },
    departments: { type: "ARRAY", items: { type: "STRING" } },
    skills: { type: "ARRAY", items: { type: "STRING" } },
    technologies: { type: "ARRAY", items: { type: "STRING" } },
    tags: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["category", "departments", "skills", "technologies", "tags"],
};

const l1QueryCache = new Map();
const l1SearchCache = new Map();

function hashValue(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text) {
  return normalizeText(text)
    .split(/[^a-z0-9+#]+/)
    .filter((t) => t.length >= 2);
}

function cleanList(arr, maxItems = 8) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || "").trim()).filter(Boolean))].slice(0, maxItems);
}

function jaccardSimilarity(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function parseWeight(envKey, fallback) {
  const n = Number(process.env[envKey]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function getSimilarityConfig() {
  const weights = {
    semantic: parseWeight("SIMILARITY_WEIGHT_SEMANTIC", 0.45),
    title: parseWeight("SIMILARITY_WEIGHT_TITLE", 0.2),
    description: parseWeight("SIMILARITY_WEIGHT_DESCRIPTION", 0.15),
    category: parseWeight("SIMILARITY_WEIGHT_CATEGORY", 0.1),
    skills: parseWeight("SIMILARITY_WEIGHT_SKILLS", 0.05),
    departments: parseWeight("SIMILARITY_WEIGHT_DEPARTMENTS", 0.05),
  };

  const duplicateThreshold = Math.min(
    Math.max(parseWeight("DUPLICATE_SIMILARITY_THRESHOLD", 0.72), 0.4),
    0.98
  );
  const relatedThreshold = Math.min(
    Math.max(parseWeight("RELATED_SIMILARITY_THRESHOLD", 0.35), 0.15),
    duplicateThreshold - 0.05
  );

  return { weights, duplicateThreshold, relatedThreshold };
}

export function buildProblemEmbeddingText(problem) {
  const desc = Array.isArray(problem.description)
    ? problem.description.join(" ")
    : String(problem.description || "");
  const parts = [
    `Title: ${String(problem.title || "").trim()}`,
    `Description: ${desc.trim().slice(0, 600)}`,
    problem.category ? `Category: ${problem.category}` : "",
    Array.isArray(problem.departments) && problem.departments.length
      ? `Departments: ${problem.departments.join(", ")}`
      : "",
    Array.isArray(problem.skills) && problem.skills.length
      ? `Skills: ${problem.skills.join(", ")}`
      : "",
    Array.isArray(problem.tags) && problem.tags.length
      ? `Tags: ${problem.tags.join(", ")}`
      : "",
  ].filter(Boolean);
  return parts.join("\n");
}

export function computeProblemContentHash(problem, model, dimensions) {
  return hashValue({
    contentVersion: CONTENT_VERSION,
    model,
    dimensions,
    text: normalizeText(buildProblemEmbeddingText(problem)),
  });
}

async function readCache(cacheKey) {
  if (mongoose.connection.readyState !== 1) return null;
  try {
    const doc = await AICache.findOne({
      cacheKey,
      expiresAt: { $gt: new Date() },
    }).lean();
    return doc?.payload || null;
  } catch {
    return null;
  }
}

async function writeCache(cacheKey, feature, model, payload, ttlMs) {
  if (mongoose.connection.readyState !== 1) return;
  try {
    await AICache.findOneAndUpdate(
      { cacheKey },
      {
        $set: {
          cacheKey,
          feature,
          model,
          payload,
          expiresAt: new Date(Date.now() + ttlMs),
        },
      },
      { upsert: true }
    );
  } catch {
    // Non-fatal
  }
}

/**
 * Rule-based + optional Gemini classification for problem submissions.
 * Uses local keyword taxonomy first; invokes Gemini only when sparse/requested.
 */
export async function classifyProblemContent(
  { title = "", description = "", category = "", useAI = true },
  { userId = null } = {}
) {
  const descText = Array.isArray(description) ? description.join(" ") : String(description || "");
  const combinedText = `${title} ${descText}`.trim();
  const tokens = tokenize(combinedText);
  const tokenSet = new Set(tokens);

  if (tokens.length < 2) {
    return {
      category: VALID_CATEGORIES.includes(category) ? category : "other",
      departments: [],
      skills: [],
      technologies: [],
      tags: [],
      source: "rules",
      confidence: 0,
    };
  }

  // Rule-based taxonomy scoring
  let bestCat = VALID_CATEGORIES.includes(category) ? category : "other";
  let bestScore = 0;
  const matchedDepts = new Set();
  const matchedSkills = new Set();
  const matchedTech = new Set();
  const matchedTags = new Set();

  for (const [cat, entry] of Object.entries(CATEGORY_TAXONOMY)) {
    let hits = 0;
    for (const kw of entry.keywords) {
      if (tokenSet.has(kw) || normalizeText(combinedText).includes(kw)) {
        hits++;
      }
    }
    if (hits > 0) {
      entry.departments.forEach((d) => matchedDepts.add(d));
      entry.skills.forEach((s) => matchedSkills.add(s));
      entry.technologies.forEach((t) => matchedTech.add(t));
      entry.tags.forEach((t) => matchedTags.add(t));
      if (hits > bestScore) {
        bestScore = hits;
        bestCat = cat;
      }
    }
  }

  const ruleResult = {
    category: bestCat,
    departments: [...matchedDepts].slice(0, 5),
    skills: [...matchedSkills].slice(0, 8),
    technologies: [...matchedTech].slice(0, 6),
    tags: [...matchedTags].slice(0, 8),
    source: "rules",
    model: null,
    confidence: Math.min(100, bestScore * 30),
  };

  // Avoid unnecessary AI calls when rule-based match is already strong (>= 2 keyword hits and skills/departments populated)
  if (!useAI || (bestScore >= 2 && ruleResult.departments.length >= 2 && ruleResult.skills.length >= 3)) {
    return ruleResult;
  }

  const config = getGeminiConfig("problem_classification");
  const cacheKey = `cls:${hashValue({ t: normalizeText(title), d: normalizeText(descText).slice(0, 500), m: config.model })}`;
  const cached = await readCache(cacheKey);
  if (cached) {
    await recordAICacheHit({ feature: "problem_classification", model: config.model, userId });
    return { ...cached, cached: true };
  }

  const sysPrompt =
    "Classify this real-world problem for SolveSphere. " +
    `Choose category strictly from: ${VALID_CATEGORIES.join(", ")}. ` +
    "Suggest 1-4 relevant engineering departments, 2-6 technical skills, 2-5 technologies, and 2-6 short search tags.";

  const aiRes = await generateGeminiJson({
    feature: "problem_classification",
    userId,
    dedupeKey: cacheKey,
    systemInstruction: sysPrompt,
    prompt: JSON.stringify({
      title: String(title).slice(0, 120),
      description: descText.slice(0, 500),
    }),
    responseSchema: CLASSIFICATION_RESPONSE_SCHEMA,
    maxOutputTokens: 280,
    temperature: 0.1,
  });

  if (!aiRes.ok || !aiRes.data) {
    return ruleResult;
  }

  const raw = aiRes.data;
  const aiCat = VALID_CATEGORIES.includes(String(raw.category || "").toLowerCase())
    ? String(raw.category).toLowerCase()
    : ruleResult.category;

  const merged = {
    category: aiCat,
    departments: cleanList([...(raw.departments || []), ...ruleResult.departments], 5),
    skills: cleanList([...(raw.skills || []), ...ruleResult.skills], 8),
    technologies: cleanList([...(raw.technologies || []), ...ruleResult.technologies], 6),
    tags: cleanList(
      [...(raw.tags || []), ...ruleResult.tags].map((t) =>
        String(t).toLowerCase().replace(/\s+/g, "_")
      ),
      8
    ),
    source: bestScore > 0 ? "hybrid" : "gemini",
    model: aiRes.model,
    confidence: 85,
  };

  await writeCache(cacheKey, "problem_classification", aiRes.model, merged, CLASSIFICATION_CACHE_TTL_MS);
  return merged;
}

/**
 * Ensure a ProblemEmbedding document exists and is up-to-date for a problem.
 * Skips regeneration if contentHash, model, and dimensions match.
 */
export async function ensureProblemEmbedding(problemDoc, { userId = null, force = false } = {}) {
  if (!problemDoc?._id) return { ok: false, reason: "missing_problem" };

  const config = getGeminiConfig("problem_embedding");
  const model = config.model;
  const dimensions = config.embeddingDimensions;
  const contentHash = computeProblemContentHash(problemDoc, model, dimensions);

  if (!force) {
    const existing = await ProblemEmbedding.findOne({ problem: problemDoc._id }).lean();
    if (
      existing &&
      existing.status === "ready" &&
      existing.contentHash === contentHash &&
      existing.model === model &&
      existing.dimensions === dimensions &&
      Array.isArray(existing.embedding) &&
      existing.embedding.length > 0
    ) {
      return { ok: true, skipped: true, embeddingDoc: existing };
    }
  }

  const text = buildProblemEmbeddingText(problemDoc);
  const embRes = await generateGeminiEmbedding({
    feature: "problem_embedding",
    userId,
    dedupeKey: `emb:${String(problemDoc._id)}:${contentHash}`,
    text,
    taskType: "RETRIEVAL_DOCUMENT",
    outputDimensionality: dimensions,
  });

  if (!embRes.ok) {
    await ProblemEmbedding.findOneAndUpdate(
      { problem: problemDoc._id },
      {
        $set: {
          problem: problemDoc._id,
          model,
          dimensions,
          contentHash,
          contentVersion: CONTENT_VERSION,
          status: "failed",
          lastError: String(embRes.message || embRes.reason || "embedding_failed").slice(0, 300),
        },
      },
      { upsert: true }
    ).catch(() => {});
    return { ok: false, reason: embRes.reason, message: embRes.message };
  }

  const saved = await ProblemEmbedding.findOneAndUpdate(
    { problem: problemDoc._id },
    {
      $set: {
        problem: problemDoc._id,
        embedding: embRes.embedding,
        dimensions: embRes.dimensions,
        model: embRes.model,
        contentHash,
        contentVersion: CONTENT_VERSION,
        status: "ready",
        lastError: undefined,
        generatedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  ).lean();

  return { ok: true, skipped: false, embeddingDoc: saved };
}

/**
 * Controlled batch backfill for existing problems without up-to-date embeddings.
 * Resumable: subsequent calls automatically skip already-ready matching hashes.
 */
export async function backfillProblemEmbeddings({
  batchSize = 10,
  force = false,
  actorId = null,
} = {}) {
  const safeBatch = Math.min(Math.max(parseInt(batchSize, 10) || 10, 1), 50);
  const config = getGeminiConfig("problem_embedding");

  const problems = await Problem.find({ isDeleted: false })
    .select("title description category departments skills tags updatedAt")
    .sort({ createdAt: -1 })
    .lean();

  const existingDocs = await ProblemEmbedding.find({
    problem: { $in: problems.map((p) => p._id) },
  })
    .select("problem contentHash model dimensions status")
    .lean();

  const existingMap = new Map(existingDocs.map((d) => [String(d.problem), d]));
  const pending = [];

  for (const p of problems) {
    const hash = computeProblemContentHash(p, config.model, config.embeddingDimensions);
    const ex = existingMap.get(String(p._id));
    const isUpToDate =
      !force &&
      ex &&
      ex.status === "ready" &&
      ex.contentHash === hash &&
      ex.model === config.model &&
      ex.dimensions === config.embeddingDimensions;
    if (!isUpToDate) {
      pending.push(p);
    }
  }

  const batch = pending.slice(0, safeBatch);
  let generated = 0;
  let skipped = problems.length - pending.length;
  let failed = 0;
  let stoppedReason = null;

  for (const p of batch) {
    const res = await ensureProblemEmbedding(p, { userId: actorId, force });
    if (res.ok) {
      if (res.skipped) skipped++;
      else generated++;
    } else {
      failed++;
      if (["missing_api_key", "daily_budget_exceeded", "global_limit_exceeded", "rate_limited"].includes(res.reason)) {
        stoppedReason = res.reason;
        break;
      }
    }
  }

  return {
    totalProblems: problems.length,
    remainingPending: Math.max(0, pending.length - generated),
    batchProcessed: batch.length,
    generated,
    skipped,
    failed,
    model: config.model,
    dimensions: config.embeddingDimensions,
    ...(stoppedReason ? { stoppedReason } : {}),
  };
}

async function getQueryEmbedding(queryText, { userId = null } = {}) {
  const normalized = normalizeText(queryText);
  if (normalized.length < 2) return { ok: false, reason: "query_too_short" };

  const config = getGeminiConfig("query_embedding");
  const cacheKey = `qemb:${hashValue({ q: normalized, m: config.model, d: config.embeddingDimensions })}`;

  const l1 = l1QueryCache.get(cacheKey);
  if (l1 && Date.now() < l1.expiresAt) {
    await recordAICacheHit({ feature: "query_embedding", model: config.model, userId });
    return { ok: true, embedding: l1.embedding, cached: true };
  }

  const l2 = await readCache(cacheKey);
  if (l2?.embedding?.length) {
    l1QueryCache.set(cacheKey, { embedding: l2.embedding, expiresAt: Date.now() + QUERY_CACHE_TTL_MS });
    await recordAICacheHit({ feature: "query_embedding", model: config.model, userId });
    return { ok: true, embedding: l2.embedding, cached: true };
  }

  const res = await generateGeminiEmbedding({
    feature: "query_embedding",
    userId,
    dedupeKey: cacheKey,
    text: normalized,
    taskType: "RETRIEVAL_QUERY",
    outputDimensionality: config.embeddingDimensions,
  });

  if (!res.ok) return res;

  l1QueryCache.set(cacheKey, { embedding: res.embedding, expiresAt: Date.now() + QUERY_CACHE_TTL_MS });
  await writeCache(cacheKey, "query_embedding", res.model, { embedding: res.embedding }, QUERY_CACHE_TTL_MS);
  return { ok: true, embedding: res.embedding, cached: false };
}

/**
 * Weighted similarity calculation between two problem-like objects.
 * Re-normalizes weights if semantic vectors are absent so keyword fallback remains bounded [0, 1].
 */
export function computeWeightedSimilarity(source, target, sourceVec = null, targetVec = null) {
  const { weights } = getSimilarityConfig();

  const srcTitleTokens = tokenize(source.title);
  const tgtTitleTokens = tokenize(target.title);
  const titleScore = jaccardSimilarity(srcTitleTokens, tgtTitleTokens);

  const srcDesc = Array.isArray(source.description)
    ? source.description.join(" ")
    : String(source.description || "");
  const tgtDesc = Array.isArray(target.description)
    ? target.description.join(" ")
    : String(target.description || "");
  const descScore = jaccardSimilarity(tokenize(srcDesc), tokenize(tgtDesc));

  const categoryScore =
    source.category && target.category && source.category === target.category ? 1 : 0;

  const srcSkills = [...(source.skills || []), ...(source.tags || []), ...(source.technologies || [])].map(normalizeText);
  const tgtSkills = [...(target.skills || []), ...(target.tags || []), ...(target.technologies || [])].map(normalizeText);
  const skillsScore = jaccardSimilarity(srcSkills, tgtSkills);

  const srcDepts = (source.departments || []).map(normalizeText);
  const tgtDepts = (target.departments || []).map(normalizeText);
  const deptScore = jaccardSimilarity(srcDepts, tgtDepts);

  const hasSemantic =
    Array.isArray(sourceVec) &&
    Array.isArray(targetVec) &&
    sourceVec.length > 0 &&
    sourceVec.length === targetVec.length;

  const rawSemantic = hasSemantic ? Math.max(0, cosineSimilarity(sourceVec, targetVec)) : 0;

  const activeWeightSum =
    (hasSemantic ? weights.semantic : 0) +
    weights.title +
    weights.description +
    weights.category +
    weights.skills +
    weights.departments;

  const weightedSum =
    (hasSemantic ? rawSemantic * weights.semantic : 0) +
    titleScore * weights.title +
    descScore * weights.description +
    categoryScore * weights.category +
    skillsScore * weights.skills +
    deptScore * weights.departments;

  const similarityScore = activeWeightSum > 0 ? Number((weightedSum / activeWeightSum).toFixed(4)) : 0;

  const reasons = [];
  if (hasSemantic && rawSemantic >= 0.65) reasons.push("Strong semantic meaning overlap");
  else if (hasSemantic && rawSemantic >= 0.45) reasons.push("Moderate semantic alignment");
  if (titleScore >= 0.3) reasons.push("Similar problem title terms");
  if (categoryScore === 1) reasons.push(`Shared category (${target.category})`);

  const sharedSkills = [...new Set(srcSkills.filter((s) => tgtSkills.includes(s)))];
  if (sharedSkills.length > 0) {
    reasons.push(`Shared skills/tags: ${sharedSkills.slice(0, 4).join(", ")}`);
  }
  const sharedDepts = [...new Set(srcDepts.filter((d) => tgtDepts.includes(d)))];
  if (sharedDepts.length > 0) {
    reasons.push(`Shared departments: ${sharedDepts.slice(0, 3).join(", ")}`);
  }

  return {
    similarityScore,
    scoreBreakdown: {
      semantic: Number(rawSemantic.toFixed(4)),
      title: Number(titleScore.toFixed(4)),
      description: Number(descScore.toFixed(4)),
      category: categoryScore,
      skills: Number(skillsScore.toFixed(4)),
      departments: Number(deptScore.toFixed(4)),
    },
    sharedSkills,
    sharedDepts,
    explanation: reasons.length > 0 ? reasons.join(" • ") : "Related problem context",
  };
}

/**
 * Semantic + keyword fallback problem search with category/department/skill filters and pagination.
 */
export async function semanticSearchProblems({
  query = "",
  category = "",
  department = "",
  skills = [],
  severity = "",
  urgency = "",
  locationType = "",
  page = 1,
  limit = 12,
  userId = null,
} = {}) {
  const startedAt = Date.now();
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 12, 1), 50);
  const cleanQuery = String(query || "").trim();

  const filter = {
    verificationStatus: "verified",
    isDeleted: false,
    isRejected: { $ne: true },
  };
  if (category) filter.category = String(category).trim().toLowerCase();
  if (severity) filter.severity = String(severity).trim().toLowerCase();
  if (urgency) filter.urgency = String(urgency).trim().toLowerCase();
  if (locationType) filter.locationType = String(locationType).trim().toLowerCase();
  if (department) {
    const escapedDept = String(department).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.departments = { $regex: new RegExp(escapedDept, "i") };
  }
  if (Array.isArray(skills) && skills.length > 0) {
    filter.skills = {
      $in: skills.map((s) => new RegExp(String(s).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")),
    };
  }

  const cacheKey = `search:${hashValue({ cleanQuery, filter, safePage, safeLimit })}`;
  const cachedSearch = l1SearchCache.get(cacheKey);
  if (cachedSearch && Date.now() < cachedSearch.expiresAt) {
    return {
      ...cachedSearch.data,
      meta: {
        ...cachedSearch.data.meta,
        cached: true,
        latencyMs: Date.now() - startedAt,
      },
    };
  }

  const candidates = await Problem.find(filter)
    .select(
      "title description category subCategory problemType locationType severity urgency skills departments tags technologies approxNoPeopleAffected problemPhoto isAdopted adoptions resolutionStatus reportedBy createdAt updatedAt"
    )
    .populate("reportedBy", "username fullname")
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();

  if (!cleanQuery || cleanQuery.length < 2) {
    const total = candidates.length;
    const totalPages = Math.ceil(total / safeLimit);
    const paged = candidates.slice((safePage - 1) * safeLimit, safePage * safeLimit);
    return {
      problems: paged,
      pagination: { total, page: safePage, limit: safeLimit, totalPages },
      meta: {
        searchMode: "standard",
        cached: false,
        scoringVersion: SCORING_VERSION,
        latencyMs: Date.now() - startedAt,
      },
    };
  }

  const qEmbRes = await getQueryEmbedding(cleanQuery, { userId });
  const hasQueryEmbedding = qEmbRes.ok && Array.isArray(qEmbRes.embedding);

  let embeddingMap = new Map();
  if (hasQueryEmbedding && candidates.length > 0) {
    const embDocs = await ProblemEmbedding.find({
      problem: { $in: candidates.map((c) => c._id) },
      status: "ready",
    })
      .select("problem embedding")
      .lean();
    embeddingMap = new Map(embDocs.map((d) => [String(d.problem), d.embedding]));
  }

  const queryTokens = tokenize(cleanQuery);
  const queryNorm = normalizeText(cleanQuery);

  const scored = candidates
    .map((p) => {
      const pVec = embeddingMap.get(String(p._id)) || null;
      const semanticSim =
        hasQueryEmbedding && pVec ? Math.max(0, cosineSimilarity(qEmbRes.embedding, pVec)) : 0;

      const textBlob = normalizeText(
        `${p.title} ${(p.description || []).join(" ")} ${p.category} ${(p.skills || []).join(" ")} ${(p.departments || []).join(" ")} ${(p.tags || []).join(" ")}`
      );
      const docTokens = tokenize(textBlob);
      const lexicalOverlap = jaccardSimilarity(queryTokens, docTokens);
      const exactPhraseBoost = textBlob.includes(queryNorm) ? 0.25 : 0;
      const tokenMatchCount = queryTokens.filter((t) => textBlob.includes(t)).length;
      const tokenCoverage = queryTokens.length > 0 ? tokenMatchCount / queryTokens.length : 0;

      const combinedScore =
        hasQueryEmbedding && pVec
          ? semanticSim * 0.65 + tokenCoverage * 0.2 + lexicalOverlap * 0.1 + exactPhraseBoost * 0.05
          : tokenCoverage * 0.6 + lexicalOverlap * 0.25 + exactPhraseBoost;

      const matchedTerms = queryTokens.filter((t) => textBlob.includes(t));

      return {
        ...p,
        similarityScore: Number(Math.min(1, combinedScore).toFixed(4)),
        semanticScore: Number(semanticSim.toFixed(4)),
        matchedTerms,
        matchReason:
          hasQueryEmbedding && pVec && semanticSim >= 0.5
            ? "Matched by semantic meaning"
            : matchedTerms.length > 0
              ? `Matched terms: ${matchedTerms.slice(0, 4).join(", ")}`
              : "Low relevance",
      };
    })
    .filter((item) => item.similarityScore >= (hasQueryEmbedding ? 0.18 : 0.05))
    .sort((a, b) => b.similarityScore - a.similarityScore);

  const total = scored.length;
  const totalPages = Math.ceil(total / safeLimit);
  const paged = scored.slice((safePage - 1) * safeLimit, safePage * safeLimit);

  const result = {
    problems: paged,
    pagination: { total, page: safePage, limit: safeLimit, totalPages },
    meta: {
      searchMode: hasQueryEmbedding ? "semantic" : "keyword_fallback",
      queryCached: Boolean(qEmbRes.cached),
      cached: false,
      scoringVersion: SCORING_VERSION,
      latencyMs: Date.now() - startedAt,
    },
  };

  l1SearchCache.set(cacheKey, { data: result, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
  return result;
}

/**
 * Check candidate problems for potential duplicates or close matches.
 */
export async function detectDuplicateProblems(
  { title = "", description = "", category = "", departments = [], skills = [], tags = [], excludeProblemId = null },
  { userId = null, useEmbeddings = true } = {}
) {
  const cleanTitle = String(title || "").trim();
  const descArr = Array.isArray(description) ? description : [String(description || "").trim()].filter(Boolean);
  if (cleanTitle.length < 4 && descArr.join(" ").length < 10) {
    return { candidates: [], hasPotentialDuplicates: false, threshold: getSimilarityConfig().duplicateThreshold };
  }

  const { duplicateThreshold, relatedThreshold } = getSimilarityConfig();
  const cacheKey = `dup:${hashValue({
    t: normalizeText(cleanTitle),
    d: normalizeText(descArr.join(" ")).slice(0, 400),
    c: category,
    ex: excludeProblemId || "",
  })}`;

  const cached = await readCache(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const existingProblems = await Problem.find({
    isDeleted: false,
    isRejected: { $ne: true },
    verificationStatus: { $in: ["verified", "pending", "under_review"] },
    ...(excludeProblemId && mongoose.isValidObjectId(excludeProblemId)
      ? { _id: { $ne: excludeProblemId } }
      : {}),
  })
    .select("title description category departments skills tags verificationStatus createdAt")
    .sort({ createdAt: -1 })
    .limit(150)
    .lean();

  if (existingProblems.length === 0) {
    return { candidates: [], hasPotentialDuplicates: false, threshold: duplicateThreshold };
  }

  const probe = {
    title: cleanTitle,
    description: descArr,
    category,
    departments,
    skills,
    tags,
  };

  let probeVec = null;
  let embMap = new Map();

  if (useEmbeddings) {
    const embRes = await generateGeminiEmbedding({
      feature: "query_embedding",
      userId,
      dedupeKey: `dup_emb:${cacheKey}`,
      text: buildProblemEmbeddingText(probe),
      taskType: "SEMANTIC_SIMILARITY",
    });
    if (embRes.ok) {
      probeVec = embRes.embedding;
      const embDocs = await ProblemEmbedding.find({
        problem: { $in: existingProblems.map((p) => p._id) },
        status: "ready",
      })
        .select("problem embedding")
        .lean();
      embMap = new Map(embDocs.map((d) => [String(d.problem), d.embedding]));
    }
  }

  const candidates = existingProblems
    .map((target) => {
      const targetVec = embMap.get(String(target._id)) || null;
      const sim = computeWeightedSimilarity(probe, target, probeVec, targetVec);
      return {
        problem: {
          _id: target._id,
          title: target.title,
          description: target.description,
          category: target.category,
          verificationStatus: target.verificationStatus,
          departments: target.departments || [],
          skills: target.skills || [],
        },
        similarityScore: sim.similarityScore,
        scoreBreakdown: sim.scoreBreakdown,
        explanation: sim.explanation,
        isPotentialDuplicate: sim.similarityScore >= duplicateThreshold,
      };
    })
    .filter((c) => c.similarityScore >= relatedThreshold)
    .sort((a, b) => b.similarityScore - a.similarityScore)
    .slice(0, 5);

  const payload = {
    candidates,
    hasPotentialDuplicates: candidates.some((c) => c.isPotentialDuplicate),
    threshold: duplicateThreshold,
    scoringVersion: SCORING_VERSION,
  };

  await writeCache(cacheKey, "duplicate_detection", "weighted_v1", payload, DUPLICATE_CACHE_TTL_MS);
  return payload;
}

/**
 * Persist ProblemRelationship records for newly created problems that have potential duplicates or strong matches.
 */
export async function recordDuplicateCandidatesForProblem(problemDoc, { userId = null } = {}) {
  if (!problemDoc?._id) return [];
  const detection = await detectDuplicateProblems(
    {
      title: problemDoc.title,
      description: problemDoc.description,
      category: problemDoc.category,
      departments: problemDoc.departments || [],
      skills: problemDoc.skills || [],
      tags: problemDoc.tags || [],
      excludeProblemId: problemDoc._id,
    },
    { userId, useEmbeddings: true }
  );

  const created = [];
  for (const cand of detection.candidates || []) {
    const isDup = cand.isPotentialDuplicate;
    const isCrossDomain = !isDup && cand.problem.category !== problemDoc.category;
    const relationshipType = isDup
      ? "potential_duplicate"
      : isCrossDomain
        ? "cross_domain"
        : "closely_related";

    const doc = await ProblemRelationship.findOneAndUpdate(
      { sourceProblem: problemDoc._id, targetProblem: cand.problem._id },
      {
        $set: {
          relationshipType,
          similarityScore: cand.similarityScore,
          scoreBreakdown: cand.scoreBreakdown,
          scoringVersion: SCORING_VERSION,
          explanation: cand.explanation,
          ...(isDup ? { duplicateStatus: "pending_review" } : {}),
        },
      },
      { upsert: true, new: true }
    ).lean();
    created.push(doc);
  }
  return created;
}

/**
 * Discover related & cross-department problems for a given problemId.
 */
export async function getRelatedProblems(problemId, { limit = 6 } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 6, 1), 15);
  const source = await Problem.findOne({ _id: problemId, isDeleted: false })
    .select("title description category departments skills tags technologies")
    .lean();
  if (!source) return null;

  const { duplicateThreshold, relatedThreshold } = getSimilarityConfig();

  const [sourceEmb, candidates] = await Promise.all([
    ProblemEmbedding.findOne({ problem: problemId, status: "ready" }).select("embedding").lean(),
    Problem.find({
      _id: { $ne: problemId },
      isDeleted: false,
      isRejected: { $ne: true },
      verificationStatus: "verified",
    })
      .select("title description category departments skills tags technologies severity urgency problemPhoto")
      .sort({ createdAt: -1 })
      .limit(120)
      .lean(),
  ]);

  const embDocs =
    sourceEmb?.embedding?.length && candidates.length > 0
      ? await ProblemEmbedding.find({
          problem: { $in: candidates.map((c) => c._id) },
          status: "ready",
        })
          .select("problem embedding")
          .lean()
      : [];

  const embMap = new Map(embDocs.map((d) => [String(d.problem), d.embedding]));

  const scored = candidates
    .map((target) => {
      const targetVec = embMap.get(String(target._id)) || null;
      const sim = computeWeightedSimilarity(source, target, sourceEmb?.embedding || null, targetVec);

      const isCrossDomain =
        target.category !== source.category ||
        (Array.isArray(target.departments) &&
          Array.isArray(source.departments) &&
          target.departments.some((d) => !source.departments.includes(d)));

      let relationshipType = "closely_related";
      if (sim.similarityScore >= duplicateThreshold) {
        relationshipType = "potential_duplicate";
      } else if (isCrossDomain) {
        relationshipType = "cross_domain";
      }

      return {
        problem: target,
        relationshipType,
        isCrossDomain,
        similarityScore: sim.similarityScore,
        scoreBreakdown: sim.scoreBreakdown,
        sharedTags: sim.sharedSkills,
        sharedDepartments: sim.sharedDepts,
        explanation: sim.explanation,
      };
    })
    .filter((r) => r.similarityScore >= relatedThreshold * 0.6 || r.sharedTags.length > 0)
    .sort((a, b) => b.similarityScore - a.similarityScore)
    .slice(0, safeLimit);

  return {
    sourceProblemId: problemId,
    scoringVersion: SCORING_VERSION,
    related: scored,
  };
}
