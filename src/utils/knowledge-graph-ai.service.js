import crypto from "crypto";
import mongoose from "mongoose";
import { GRAPH_LIMITS } from "../config/knowledge-graph.config.js";
import { AICache } from "../models/ai-cache.models.js";
import { Problem } from "../models/problem.models.js";
import { generateGeminiJson, recordAICacheHit } from "./gemini.service.js";
import {
  upsertGraphEdge,
  upsertKnowledgeNode,
} from "./knowledge-graph.service.js";

const ALLOWED_AI_REL_TYPES = [
  "POTENTIALLY_DEPENDS_ON",
  "POTENTIAL_SUBPROBLEM_OF",
  "RELATED_TO",
];

const AI_REL_SCHEMA = {
  type: "OBJECT",
  properties: {
    relationships: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          targetProblemId: { type: "STRING" },
          relationshipType: { type: "STRING" },
          confidence: { type: "NUMBER" },
          evidence: { type: "STRING" },
          explanation: { type: "STRING" },
        },
        required: ["targetProblemId", "relationshipType", "confidence", "evidence", "explanation"],
      },
    },
  },
  required: ["relationships"],
};

function hashValue(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

/**
 * Optional AI-assisted extraction for complex dependency/subproblem relationships.
 * Strictly stores results as `pending_review` and never auto-verifies.
 */
export async function extractComplexRelationshipsWithAI(
  sourceProblemId,
  candidateProblemIds = [],
  { actorId = null } = {}
) {
  const limitedIds = candidateProblemIds
    .filter((id) => mongoose.isValidObjectId(id) && String(id) !== String(sourceProblemId))
    .slice(0, GRAPH_LIMITS.aiExtractionCandidateLimit);

  if (limitedIds.length === 0) {
    return { ok: true, extracted: 0, relationships: [] };
  }

  const [source, candidates] = await Promise.all([
    Problem.findOne({ _id: sourceProblemId, isDeleted: false, verificationStatus: "verified" })
      .select("title description category")
      .lean(),
    Problem.find({
      _id: { $in: limitedIds },
      isDeleted: false,
      verificationStatus: "verified",
    })
      .select("title description category")
      .lean(),
  ]);

  if (!source || candidates.length === 0) {
    return { ok: false, reason: "missing_problems", extracted: 0, relationships: [] };
  }

  const cacheKey = `kg_ai:${hashValue({
    s: String(source._id),
    st: source.title,
    c: candidates.map((c) => `${c._id}:${c.title}`),
  })}`;

  if (mongoose.connection.readyState === 1) {
    const cached = await AICache.findOne({
      cacheKey,
      expiresAt: { $gt: new Date() },
    }).lean();
    if (cached?.payload) {
      await recordAICacheHit({ feature: "kg_relationship_extraction", userId: actorId });
      return { ok: true, cached: true, ...cached.payload };
    }
  }

  const sysInstruction =
    "Analyze whether the source problem has a structural relationship with any candidate problem. " +
    `Allowed relationshipType values: ${ALLOWED_AI_REL_TYPES.join(", ")}. ` +
    "Cite direct evidence from the supplied text. Only include well-supported pairs (confidence 0 to 1).";

  const prompt = JSON.stringify({
    sourceProblem: {
      id: String(source._id),
      title: source.title,
      excerpt: (source.description || []).join(" ").slice(0, 300),
      category: source.category,
    },
    candidates: candidates.map((c) => ({
      id: String(c._id),
      title: c.title,
      excerpt: (c.description || []).join(" ").slice(0, 260),
      category: c.category,
    })),
  });

  const aiRes = await generateGeminiJson({
    feature: "kg_relationship_extraction",
    userId: actorId,
    dedupeKey: cacheKey,
    systemInstruction: sysInstruction,
    prompt,
    responseSchema: AI_REL_SCHEMA,
    maxOutputTokens: 450,
    temperature: 0.1,
  });

  if (!aiRes.ok || !Array.isArray(aiRes.data?.relationships)) {
    return { ok: false, reason: aiRes.reason || "ai_unavailable", extracted: 0, relationships: [] };
  }

  const candidateMap = new Map(candidates.map((c) => [String(c._id), c]));
  const sourceNode = await upsertKnowledgeNode({
    nodeType: "problem",
    entityId: source._id,
    entityModel: "Problem",
    name: source.title,
    metadata: { category: source.category },
  });

  const stored = [];
  for (const item of aiRes.data.relationships) {
    const tid = String(item?.targetProblemId || "").trim();
    const targetDoc = candidateMap.get(tid);
    if (!targetDoc) continue;
    if (!ALLOWED_AI_REL_TYPES.includes(item.relationshipType)) continue;
    if (typeof item.evidence !== "string" || item.evidence.trim().length < 5) continue;

    const conf = Math.max(0, Math.min(1, Number(item.confidence) || 0));
    if (conf < 0.5) continue;

    const targetNode = await upsertKnowledgeNode({
      nodeType: "problem",
      entityId: targetDoc._id,
      entityModel: "Problem",
      name: targetDoc.title,
      metadata: { category: targetDoc.category },
    });

    const edge = await upsertGraphEdge({
      sourceNodeId: sourceNode._id,
      targetNodeId: targetNode._id,
      relationshipType: item.relationshipType,
      relationshipScope:
        source.category !== targetDoc.category ? "cross_domain" : "intra_domain",
      strength: conf,
      confidence: conf,
      evidence: [item.evidence.trim()],
      explanation: String(item.explanation || item.evidence).trim(),
      generationMethod: "ai_assisted",
      validationStatus: "pending_review",
    });
    if (edge) stored.push(edge);
  }

  const result = { extracted: stored.length, relationships: stored };
  if (mongoose.connection.readyState === 1) {
    await AICache.findOneAndUpdate(
      { cacheKey },
      {
        $set: {
          cacheKey,
          feature: "kg_relationship_extraction",
          model: aiRes.model,
          payload: result,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      },
      { upsert: true }
    ).catch(() => {});
  }

  return { ok: true, cached: false, ...result };
}
