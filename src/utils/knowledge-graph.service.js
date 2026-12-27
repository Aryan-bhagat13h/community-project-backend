import crypto from "crypto";
import mongoose from "mongoose";
import {
  DEPENDENCY_RELATIONSHIPS,
  getGraphScoringWeights,
  GRAPH_ALGORITHM_VERSION,
  GRAPH_LIMITS,
  GRAPH_THRESHOLDS,
  RELATIONSHIP_TYPES,
  SYMMETRIC_RELATIONSHIPS,
} from "../config/knowledge-graph.config.js";
import { KnowledgeEdge } from "../models/knowledge-edge.models.js";
import { KnowledgeNode } from "../models/knowledge-node.models.js";
import { Problem } from "../models/problem.models.js";
import { ProblemEmbedding } from "../models/problem-embedding.models.js";
import { Project } from "../models/project.models.js";
import { cosineSimilarity } from "./gemini.service.js";
import { normalizeSkillName } from "./skill-compatibility.service.js";

const l1GraphCache = new Map();

function hashValue(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

function normalizeLabel(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function cleanList(arr = [], max = 10) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || "").trim()).filter(Boolean))].slice(0, max);
}

function jaccard(a = [], b = []) {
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

export function invalidateKnowledgeGraphCache() {
  l1GraphCache.clear();
}

export async function upsertKnowledgeNode({
  nodeType,
  entityId = null,
  entityModel = null,
  name,
  normalizedName = null,
  metadata = {},
  contentHash = null,
}) {
  const cleanName = String(name || "").trim().slice(0, 200);
  if (!cleanName) return null;

  const norm = normalizedName || normalizeSkillName(cleanName) || normalizeLabel(cleanName);
  const nodeKey =
    entityId && (nodeType === "problem" || nodeType === "project")
      ? `${nodeType}:${String(entityId)}`
      : `${nodeType}:${norm}`;

  return KnowledgeNode.findOneAndUpdate(
    { nodeKey },
    {
      $set: {
        nodeKey,
        nodeType,
        ...(entityId ? { entityId } : {}),
        ...(entityModel ? { entityModel } : {}),
        name: cleanName,
        normalizedName: norm,
        metadata,
        status: "active",
        ...(contentHash ? { contentHash } : {}),
      },
    },
    { upsert: true, new: true }
  ).lean();
}

export async function upsertGraphEdge({
  sourceNodeId,
  targetNodeId,
  relationshipType,
  relationshipScope = "attribute",
  strength,
  confidence = 0.75,
  factorContributions = {},
  evidence = [],
  explanation = "",
  generationMethod = "metadata",
  validationStatus = "automatically_generated",
  contentHash = null,
}) {
  if (!sourceNodeId || !targetNodeId) return null;
  if (String(sourceNodeId) === String(targetNodeId)) return null;
  if (!RELATIONSHIP_TYPES.includes(relationshipType)) return null;

  let src = sourceNodeId;
  let tgt = targetNodeId;
  if (SYMMETRIC_RELATIONSHIPS.has(relationshipType) && String(src) > String(tgt)) {
    src = targetNodeId;
    tgt = sourceNodeId;
  }

  const existing = await KnowledgeEdge.findOne({
    sourceNode: src,
    targetNode: tgt,
    relationshipType,
  }).lean();

  // Never overwrite manually verified or rejected edges unless content changed and not verified
  if (existing && (existing.validationStatus === "verified" || existing.validationStatus === "rejected")) {
    return existing;
  }

  const safeStrength = Number(Math.max(0, Math.min(1, Number(strength) || 0)).toFixed(4));
  const safeConfidence = Number(Math.max(0, Math.min(1, Number(confidence) || 0)).toFixed(4));

  return KnowledgeEdge.findOneAndUpdate(
    { sourceNode: src, targetNode: tgt, relationshipType },
    {
      $set: {
        relationshipScope,
        strength: safeStrength,
        confidence: safeConfidence,
        factorContributions,
        evidence: cleanList(evidence, 6),
        explanation: String(explanation || "").slice(0, 500),
        generationMethod,
        validationStatus,
        algorithmVersion: GRAPH_ALGORITHM_VERSION,
        ...(contentHash ? { contentHash } : {}),
      },
    },
    { upsert: true, new: true }
  ).lean();
}

/**
 * Compute hybrid problem-to-problem relationship strength.
 * Excludes missing factors and normalizes remaining weights.
 */
export function computeHybridEdgeStrength(
  probA,
  probB,
  vecA = null,
  vecB = null,
  ablation = "default"
) {
  const weights = getGraphScoringWeights(ablation);

  const hasSem = Array.isArray(vecA) && Array.isArray(vecB) && vecA.length > 0 && vecA.length === vecB.length;
  const semScore = hasSem ? Math.max(0, cosineSimilarity(vecA, vecB)) : null;

  const skillsA = (probA.skills || []).map(normalizeSkillName).filter(Boolean);
  const skillsB = (probB.skills || []).map(normalizeSkillName).filter(Boolean);
  const hasSkills = skillsA.length > 0 && skillsB.length > 0;
  const skillScore = hasSkills ? jaccard(skillsA, skillsB) : null;

  const techA = (probA.technologies || []).map(normalizeSkillName).filter(Boolean);
  const techB = (probB.technologies || []).map(normalizeSkillName).filter(Boolean);
  const hasTech = techA.length > 0 && techB.length > 0;
  const techScore = hasTech ? jaccard(techA, techB) : null;

  const domA = (probA.departments || []).map(normalizeLabel).filter(Boolean);
  const domB = (probB.departments || []).map(normalizeLabel).filter(Boolean);
  const hasDom = domA.length > 0 && domB.length > 0;
  const domScore = hasDom ? jaccard(domA, domB) : null;

  const hasCat = Boolean(probA.category && probB.category);
  const catScore = hasCat ? (probA.category === probB.category ? 1 : 0) : null;

  const factors = {
    semantic: semScore,
    skills: skillScore,
    technologies: techScore,
    domain: domScore,
    category: catScore,
  };

  let activeWeight = 0;
  let weightedSum = 0;
  for (const [k, val] of Object.entries(factors)) {
    const w = weights[k] || 0;
    if (val !== null && Number.isFinite(val) && w > 0) {
      activeWeight += w;
      weightedSum += val * w;
    }
  }

  const strength = activeWeight > 0 ? Number((weightedSum / activeWeight).toFixed(4)) : 0;

  const sharedSkills = [...new Set(skillsA.filter((s) => skillsB.includes(s)))];
  const sharedTechs = [...new Set(techA.filter((t) => techB.includes(t)))];
  const sharedDomains = [...new Set(domA.filter((d) => domB.includes(d)))];

  const isCrossDomain =
    (hasCat && probA.category !== probB.category) ||
    (hasDom && domA.some((d) => !domB.includes(d)));

  let relationshipType = "RELATED_TO";
  if (semScore !== null && semScore >= 0.85) {
    relationshipType = "SIMILAR_TO";
  } else if (sharedTechs.length >= 2 && techScore >= 0.5) {
    relationshipType = "SHARES_TECHNOLOGY_WITH";
  } else if (sharedSkills.length >= 2 && skillScore >= 0.5) {
    relationshipType = "SHARES_SKILLS_WITH";
  } else if (sharedDomains.length > 0 && domScore >= 0.5) {
    relationshipType = "SHARES_DOMAIN_WITH";
  }

  const relationshipScope =
    isCrossDomain && (sharedTechs.length > 0 || sharedSkills.length > 0)
      ? "interdisciplinary"
      : isCrossDomain
        ? "cross_domain"
        : "intra_domain";

  const evidence = [];
  if (hasCat && probA.category === probB.category) {
    evidence.push(`Shared category: ${probA.category.replace(/_/g, " ")}`);
  } else if (isCrossDomain) {
    evidence.push(`Cross-domain bridge (${probA.category} ↔ ${probB.category})`);
  }
  if (sharedDomains.length > 0) {
    evidence.push(`Shared domains: ${sharedDomains.slice(0, 3).join(", ")}`);
  }
  if (sharedTechs.length > 0) {
    evidence.push(`Shared technologies: ${sharedTechs.slice(0, 4).join(", ")}`);
  }
  if (sharedSkills.length > 0) {
    evidence.push(`Shared skills: ${sharedSkills.slice(0, 4).join(", ")}`);
  }
  if (semScore !== null && semScore >= 0.6) {
    evidence.push(`High semantic alignment (${Math.round(semScore * 100)}%)`);
  }

  const explanation =
    evidence.length > 0
      ? `Connected via ${evidence.join("; ")}.`
      : "Connected via overall problem metadata and semantic context.";

  return {
    strength,
    confidence: Number(Math.min(0.95, 0.45 + activeWeight * 0.5).toFixed(4)),
    relationshipType,
    relationshipScope,
    factorContributions: {
      semantic: semScore !== null ? Number(semScore.toFixed(4)) : null,
      skills: skillScore !== null ? Number(skillScore.toFixed(4)) : null,
      technologies: techScore !== null ? Number(techScore.toFixed(4)) : null,
      domain: domScore !== null ? Number(domScore.toFixed(4)) : null,
      category: catScore,
    },
    evidence,
    explanation,
  };
}

/**
 * Idempotently synchronize a verified Problem and its metadata + related problems into the Knowledge Graph.
 */
export async function syncProblemToKnowledgeGraph(problemId, { force = false } = {}) {
  if (!problemId || !mongoose.isValidObjectId(problemId)) {
    return { ok: false, reason: "invalid_id" };
  }

  const problem = await Problem.findById(problemId)
    .select(
      "title category subCategory problemType severity urgency departments skills technologies tags verificationStatus isDeleted isRejected updatedAt"
    )
    .lean();

  if (!problem || problem.isDeleted || problem.isRejected || problem.verificationStatus !== "verified") {
    await deactivateProblemInKnowledgeGraph(problemId);
    return { ok: false, reason: "not_verified_or_deleted" };
  }

  const contentHash = hashValue({
    title: problem.title,
    category: problem.category,
    departments: problem.departments || [],
    skills: problem.skills || [],
    technologies: problem.technologies || [],
    tags: problem.tags || [],
  });

  const existingNode = await KnowledgeNode.findOne({
    nodeKey: `problem:${String(problem._id)}`,
  }).lean();

  if (!force && existingNode && existingNode.status === "active" && existingNode.contentHash === contentHash) {
    return { ok: true, skipped: true, node: existingNode };
  }

  const problemNode = await upsertKnowledgeNode({
    nodeType: "problem",
    entityId: problem._id,
    entityModel: "Problem",
    name: problem.title,
    normalizedName: normalizeLabel(problem.title),
    metadata: {
      category: problem.category,
      severity: problem.severity,
      urgency: problem.urgency,
      departments: problem.departments || [],
    },
    contentHash,
  });

  // Remove stale auto-generated attribute edges from this problem before re-syncing
  await KnowledgeEdge.deleteMany({
    sourceNode: problemNode._id,
    validationStatus: "automatically_generated",
    relationshipType: {
      $in: [
        "BELONGS_TO_CATEGORY",
        "BELONGS_TO_DOMAIN",
        "REQUIRES_SKILL",
        "USES_TECHNOLOGY",
        "MAY_USE_TECHNOLOGY",
      ],
    },
  });

  let edgesCreated = 0;

  // 1. Category node
  if (problem.category) {
    const catNode = await upsertKnowledgeNode({
      nodeType: "category",
      name: problem.category.replace(/_/g, " "),
      normalizedName: normalizeLabel(problem.category),
    });
    if (catNode) {
      await upsertGraphEdge({
        sourceNodeId: problemNode._id,
        targetNodeId: catNode._id,
        relationshipType: "BELONGS_TO_CATEGORY",
        relationshipScope: "attribute",
        strength: 1,
        confidence: 1,
        evidence: [`Problem category is ${problem.category}`],
        explanation: `Belongs to category "${problem.category.replace(/_/g, " ")}".`,
        generationMethod: "metadata",
      });
      edgesCreated++;
    }
  }

  // 2. Domain / Department nodes
  for (const dept of cleanList(problem.departments, 6)) {
    const domNode = await upsertKnowledgeNode({
      nodeType: "domain",
      name: dept,
      normalizedName: normalizeLabel(dept),
    });
    if (domNode) {
      await upsertGraphEdge({
        sourceNodeId: problemNode._id,
        targetNodeId: domNode._id,
        relationshipType: "BELONGS_TO_DOMAIN",
        relationshipScope: "attribute",
        strength: 0.9,
        confidence: 0.9,
        evidence: [`Associated department/domain: ${dept}`],
        explanation: `Belongs to domain "${dept}".`,
        generationMethod: "metadata",
      });
      edgesCreated++;
    }
  }

  // 3. Skill nodes
  const skillNodes = [];
  for (const rawSkill of cleanList(problem.skills, 10)) {
    const norm = normalizeSkillName(rawSkill);
    if (!norm) continue;
    const skNode = await upsertKnowledgeNode({
      nodeType: "skill",
      name: rawSkill,
      normalizedName: norm,
    });
    if (skNode) {
      skillNodes.push(skNode);
      await upsertGraphEdge({
        sourceNodeId: problemNode._id,
        targetNodeId: skNode._id,
        relationshipType: "REQUIRES_SKILL",
        relationshipScope: "attribute",
        strength: 0.85,
        confidence: 0.85,
        evidence: [`Skill "${rawSkill}" is listed in problem requirements.`],
        explanation: `Requires skill "${rawSkill}".`,
        generationMethod: "metadata",
      });
      edgesCreated++;
    }
  }

  // 4. Technology nodes (distinguish confirmed vs suggested)
  const confirmedTechs = cleanList(problem.technologies, 8);
  const suggestedTechs = cleanList(problem.aiClassification?.suggestedTechnologies, 6).filter(
    (t) => !confirmedTechs.some((ct) => normalizeSkillName(ct) === normalizeSkillName(t))
  );

  for (const tech of confirmedTechs) {
    const norm = normalizeSkillName(tech);
    if (!norm) continue;
    const techNode = await upsertKnowledgeNode({
      nodeType: "technology",
      name: tech,
      normalizedName: norm,
    });
    if (techNode) {
      await upsertGraphEdge({
        sourceNodeId: problemNode._id,
        targetNodeId: techNode._id,
        relationshipType: "USES_TECHNOLOGY",
        relationshipScope: "attribute",
        strength: 0.85,
        confidence: 0.85,
        evidence: [`Technology "${tech}" is specified for this problem.`],
        explanation: `Uses technology "${tech}".`,
        generationMethod: "metadata",
      });
      edgesCreated++;
      if (skillNodes[0]) {
        await upsertGraphEdge({
          sourceNodeId: techNode._id,
          targetNodeId: skillNodes[0]._id,
          relationshipType: "ASSOCIATED_WITH_SKILL",
          relationshipScope: "attribute",
          strength: 0.65,
          confidence: 0.65,
          evidence: [`Co-occurs on problem "${problem.title}".`],
          explanation: `"${tech}" is associated with "${skillNodes[0].name}".`,
          generationMethod: "rule_based",
        });
      }
    }
  }

  for (const sugTech of suggestedTechs) {
    const norm = normalizeSkillName(sugTech);
    if (!norm) continue;
    const techNode = await upsertKnowledgeNode({
      nodeType: "technology",
      name: sugTech,
      normalizedName: norm,
    });
    if (techNode) {
      await upsertGraphEdge({
        sourceNodeId: problemNode._id,
        targetNodeId: techNode._id,
        relationshipType: "MAY_USE_TECHNOLOGY",
        relationshipScope: "attribute",
        strength: 0.55,
        confidence: 0.55,
        evidence: [`AI-suggested technology "${sugTech}" (not confirmed requirement).`],
        explanation: `May use "${sugTech}".`,
        generationMethod: "rule_based",
      });
    }
  }

  // 5. Linked active Projects (ADDRESSES_PROBLEM)
  const linkedProjects = await Project.find({
    problem: problem._id,
    status: { $ne: "cancelled" },
  })
    .select("projectName status technologies")
    .limit(5)
    .lean();

  for (const proj of linkedProjects) {
    const projNode = await upsertKnowledgeNode({
      nodeType: "project",
      entityId: proj._id,
      entityModel: "Project",
      name: proj.projectName,
      normalizedName: normalizeLabel(proj.projectName),
      metadata: { status: proj.status },
    });
    if (projNode) {
      await upsertGraphEdge({
        sourceNodeId: projNode._id,
        targetNodeId: problemNode._id,
        relationshipType: "ADDRESSES_PROBLEM",
        relationshipScope: "attribute",
        strength: 1,
        confidence: 1,
        evidence: [`Project "${proj.projectName}" addresses this problem.`],
        explanation: `Project "${proj.projectName}" is an active solution attempt.`,
        generationMethod: "metadata",
      });
    }
  }

  // 6. Problem-to-Problem hybrid semantic & metadata relationships
  const [srcEmb, otherProblems] = await Promise.all([
    ProblemEmbedding.findOne({ problem: problem._id, status: "ready" }).select("embedding").lean(),
    Problem.find({
      _id: { $ne: problem._id },
      isDeleted: false,
      isRejected: { $ne: true },
      verificationStatus: "verified",
    })
      .select("title category departments skills technologies")
      .sort({ createdAt: -1 })
      .limit(GRAPH_LIMITS.candidateProblemsLimit)
      .lean(),
  ]);

  if (otherProblems.length > 0) {
    const otherEmbDocs = srcEmb?.embedding?.length
      ? await ProblemEmbedding.find({
          problem: { $in: otherProblems.map((p) => p._id) },
          status: "ready",
        })
          .select("problem embedding")
          .lean()
      : [];
    const embMap = new Map(otherEmbDocs.map((d) => [String(d.problem), d.embedding]));

    const scoredPairs = otherProblems
      .map((other) => ({
        other,
        calc: computeHybridEdgeStrength(
          problem,
          other,
          srcEmb?.embedding || null,
          embMap.get(String(other._id)) || null
        ),
      }))
      .filter((x) => x.calc.strength >= GRAPH_THRESHOLDS.weak)
      .sort((a, b) => b.calc.strength - a.calc.strength)
      .slice(0, GRAPH_LIMITS.maxEdgesPerProblem);

    for (const { other, calc } of scoredPairs) {
      const otherNode = await upsertKnowledgeNode({
        nodeType: "problem",
        entityId: other._id,
        entityModel: "Problem",
        name: other.title,
        normalizedName: normalizeLabel(other.title),
        metadata: { category: other.category, departments: other.departments || [] },
      });
      if (!otherNode) continue;

      await upsertGraphEdge({
        sourceNodeId: problemNode._id,
        targetNodeId: otherNode._id,
        relationshipType: calc.relationshipType,
        relationshipScope: calc.relationshipScope,
        strength: calc.strength,
        confidence: calc.confidence,
        factorContributions: calc.factorContributions,
        evidence: calc.evidence,
        explanation: calc.explanation,
        generationMethod:
          calc.factorContributions.semantic !== null ? "semantic_similarity" : "metadata",
        validationStatus: "automatically_generated",
      });
      edgesCreated++;
    }
  }

  invalidateKnowledgeGraphCache();
  return { ok: true, skipped: false, node: problemNode, edgesCreated };
}

export async function deactivateProblemInKnowledgeGraph(problemId) {
  if (!problemId || !mongoose.isValidObjectId(problemId)) return;
  const node = await KnowledgeNode.findOneAndUpdate(
    { nodeKey: `problem:${String(problemId)}` },
    { $set: { status: "inactive" } },
    { new: true }
  ).lean();
  if (node) {
    await KnowledgeEdge.deleteMany({
      $or: [{ sourceNode: node._id }, { targetNode: node._id }],
      validationStatus: "automatically_generated",
    });
    invalidateKnowledgeGraphCache();
  }
}

/**
 * Multi-hop neighborhood retrieval centered on a Problem.
 */
export async function getProblemNeighborhood(
  problemId,
  {
    depth = 1,
    minStrength = 0,
    relationshipTypes = [],
    nodeTypes = [],
    limitNodes = GRAPH_LIMITS.maxReturnedNodes,
  } = {}
) {
  const safeDepth = Math.min(Math.max(parseInt(depth, 10) || 1, 1), GRAPH_LIMITS.maxTraversalDepth);
  const safeMinStrength = Math.max(0, Math.min(1, Number(minStrength) || 0));
  const safeNodeLimit = Math.min(Math.max(parseInt(limitNodes, 10) || 30, 5), GRAPH_LIMITS.maxReturnedNodes);

  const cacheKey = `nbr:${problemId}:${safeDepth}:${safeMinStrength}:${relationshipTypes.join(",")}:${nodeTypes.join(",")}`;
  const cached = l1GraphCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }

  let centerNode = await KnowledgeNode.findOne({
    nodeKey: `problem:${String(problemId)}`,
    status: "active",
  }).lean();

  if (!centerNode) {
    const syncRes = await syncProblemToKnowledgeGraph(problemId);
    if (!syncRes.ok || !syncRes.node) return null;
    centerNode = syncRes.node;
  }

  const visitedNodeIds = new Set([String(centerNode._id)]);
  const nodesMap = new Map([[String(centerNode._id), centerNode]]);
  const edgesMap = new Map();
  let frontier = [centerNode._id];

  for (let hop = 0; hop < safeDepth && frontier.length > 0; hop++) {
    if (nodesMap.size >= safeNodeLimit) break;

    const edgeFilter = {
      $or: [{ sourceNode: { $in: frontier } }, { targetNode: { $in: frontier } }],
      validationStatus: { $ne: "rejected" },
      strength: { $gte: safeMinStrength },
      ...(relationshipTypes.length > 0 ? { relationshipType: { $in: relationshipTypes } } : {}),
    };

    const hopEdges = await KnowledgeEdge.find(edgeFilter)
      .sort({ strength: -1 })
      .limit(GRAPH_LIMITS.maxReturnedEdges)
      .lean();

    const neighborIds = new Set();
    for (const e of hopEdges) {
      const s = String(e.sourceNode);
      const t = String(e.targetNode);
      if (!visitedNodeIds.has(s)) neighborIds.add(e.sourceNode);
      if (!visitedNodeIds.has(t)) neighborIds.add(e.targetNode);
    }

    const neighborDocs = neighborIds.size
      ? await KnowledgeNode.find({
          _id: { $in: [...neighborIds] },
          status: "active",
          ...(nodeTypes.length > 0 ? { nodeType: { $in: nodeTypes } } : {}),
        }).lean()
      : [];

    const nextFrontier = [];
    for (const n of neighborDocs) {
      if (nodesMap.size >= safeNodeLimit) break;
      const nid = String(n._id);
      if (!visitedNodeIds.has(nid)) {
        visitedNodeIds.add(nid);
        nodesMap.set(nid, n);
        nextFrontier.push(n._id);
      }
    }

    for (const e of hopEdges) {
      if (nodesMap.has(String(e.sourceNode)) && nodesMap.has(String(e.targetNode))) {
        edgesMap.set(String(e._id), e);
      }
    }

    frontier = nextFrontier;
  }

  const nodes = [...nodesMap.values()].map((n) => ({
    id: String(n._id),
    nodeKey: n.nodeKey,
    type: n.nodeType,
    entityId: n.entityId ? String(n.entityId) : null,
    label: n.name,
    metadata: n.metadata || {},
  }));

  const edges = [...edgesMap.values()].map((e) => ({
    id: String(e._id),
    source: String(e.sourceNode),
    target: String(e.targetNode),
    type: e.relationshipType,
    scope: e.relationshipScope,
    strength: e.strength,
    confidence: e.confidence,
    validationStatus: e.validationStatus,
    generationMethod: e.generationMethod,
    evidence: e.evidence || [],
    explanation: e.explanation || "",
    factorContributions: e.factorContributions || {},
  }));

  const payload = {
    centerNode: String(centerNode._id),
    centerEntityId: String(problemId),
    depth: safeDepth,
    algorithmVersion: GRAPH_ALGORITHM_VERSION,
    nodes,
    edges,
  };

  l1GraphCache.set(cacheKey, { data: payload, expiresAt: Date.now() + GRAPH_LIMITS.cacheTtlMs });
  return payload;
}

/**
 * Bounded BFS path finder between a source problem and connected problems (1-3 hops).
 */
export async function findProblemPaths(problemId, { maxHops = 2, limit = 10 } = {}) {
  const safeHops = Math.min(Math.max(parseInt(maxHops, 10) || 2, 1), GRAPH_LIMITS.maxTraversalDepth);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 20);

  const graph = await getProblemNeighborhood(problemId, {
    depth: safeHops,
    minStrength: GRAPH_THRESHOLDS.weak,
  });
  if (!graph) return null;

  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const adj = new Map();
  for (const e of graph.edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source).push({ next: e.target, edge: e });
    adj.get(e.target).push({ next: e.source, edge: e });
  }

  const paths = [];
  const queue = [{ nodeId: graph.centerNode, steps: [], visited: new Set([graph.centerNode]), minStrength: 1 }];

  while (queue.length > 0 && paths.length < safeLimit * 3) {
    const cur = queue.shift();
    if (cur.steps.length > 0) {
      const endNode = nodeById.get(cur.nodeId);
      if (endNode?.type === "problem" && cur.nodeId !== graph.centerNode) {
        paths.push({
          targetProblemId: endNode.entityId,
          targetTitle: endNode.label,
          hops: cur.steps.length,
          pathStrength: Number(cur.minStrength.toFixed(4)),
          steps: cur.steps,
        });
      }
    }
    if (cur.steps.length >= safeHops) continue;

    for (const { next, edge } of adj.get(cur.nodeId) || []) {
      if (cur.visited.has(next)) continue;
      const nextNode = nodeById.get(next);
      if (!nextNode) continue;
      const nextVisited = new Set(cur.visited);
      nextVisited.add(next);
      queue.push({
        nodeId: next,
        steps: [
          ...cur.steps,
          {
            from: nodeById.get(cur.nodeId)?.label,
            relationshipType: edge.type,
            to: nextNode.label,
            toType: nextNode.type,
            strength: edge.strength,
          },
        ],
        visited: nextVisited,
        minStrength: Math.min(cur.minStrength, edge.strength),
      });
    }
  }

  paths.sort((a, b) => a.hops - b.hops || b.pathStrength - a.pathStrength);
  return {
    sourceProblemId: problemId,
    maxHops: safeHops,
    paths: paths.slice(0, safeLimit),
  };
}

export async function searchKnowledgeNodes({ query = "", nodeType = "", page = 1, limit = 20 } = {}) {
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
  const filter = { status: "active" };
  if (nodeType) filter.nodeType = nodeType;
  if (query.trim()) {
    const pattern = new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: pattern }, { normalizedName: pattern }];
  }

  const [nodes, total] = await Promise.all([
    KnowledgeNode.find(filter)
      .sort({ updatedAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    KnowledgeNode.countDocuments(filter),
  ]);

  return {
    nodes,
    pagination: { total, page: safePage, limit: safeLimit, totalPages: Math.ceil(total / safeLimit) },
  };
}

export async function getCrossDomainConnections({ page = 1, limit = 20 } = {}) {
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);

  const filter = {
    relationshipScope: { $in: ["cross_domain", "interdisciplinary"] },
    validationStatus: { $ne: "rejected" },
  };

  const [edges, total] = await Promise.all([
    KnowledgeEdge.find(filter)
      .populate("sourceNode", "name nodeType entityId metadata")
      .populate("targetNode", "name nodeType entityId metadata")
      .sort({ strength: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    KnowledgeEdge.countDocuments(filter),
  ]);

  return {
    connections: edges,
    pagination: { total, page: safePage, limit: safeLimit, totalPages: Math.ceil(total / safeLimit) },
  };
}

export async function getProblemsByTechnology(techParam, { page = 1, limit = 20 } = {}) {
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);

  let techNode = null;
  if (mongoose.isValidObjectId(techParam)) {
    techNode = await KnowledgeNode.findOne({ _id: techParam, nodeType: "technology", status: "active" }).lean();
  }
  if (!techNode) {
    const norm = normalizeSkillName(techParam) || normalizeLabel(techParam);
    techNode = await KnowledgeNode.findOne({ nodeType: "technology", normalizedName: norm, status: "active" }).lean();
  }
  if (!techNode) {
    return { technology: null, problems: [], pagination: { total: 0, page: safePage, limit: safeLimit, totalPages: 0 } };
  }

  const edgeFilter = {
    targetNode: techNode._id,
    relationshipType: { $in: ["USES_TECHNOLOGY", "MAY_USE_TECHNOLOGY"] },
    validationStatus: { $ne: "rejected" },
  };

  const [edges, total] = await Promise.all([
    KnowledgeEdge.find(edgeFilter)
      .populate("sourceNode", "name entityId metadata status")
      .sort({ strength: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    KnowledgeEdge.countDocuments(edgeFilter),
  ]);

  const problems = edges
    .filter((e) => e.sourceNode?.status === "active")
    .map((e) => ({
      problemId: e.sourceNode.entityId,
      title: e.sourceNode.name,
      metadata: e.sourceNode.metadata,
      relationshipType: e.relationshipType,
      strength: e.strength,
      validationStatus: e.validationStatus,
    }));

  return {
    technology: techNode,
    problems,
    pagination: { total, page: safePage, limit: safeLimit, totalPages: Math.ceil(total / safeLimit) },
  };
}

export async function createManualRelationship({
  sourceProblemId,
  targetProblemId,
  relationshipType,
  strength = 0.8,
  evidence = [],
  explanation = "",
  actorId,
}) {
  if (!RELATIONSHIP_TYPES.includes(relationshipType)) {
    throw new Error("Invalid relationshipType");
  }
  const [srcNode, tgtNode] = await Promise.all([
    KnowledgeNode.findOne({ nodeKey: `problem:${String(sourceProblemId)}`, status: "active" }).lean(),
    KnowledgeNode.findOne({ nodeKey: `problem:${String(targetProblemId)}`, status: "active" }).lean(),
  ]);
  const sNode = srcNode || (await syncProblemToKnowledgeGraph(sourceProblemId)).node;
  const tNode = tgtNode || (await syncProblemToKnowledgeGraph(targetProblemId)).node;
  if (!sNode || !tNode) return null;

  let src = sNode._id;
  let tgt = tNode._id;
  if (SYMMETRIC_RELATIONSHIPS.has(relationshipType) && String(src) > String(tgt)) {
    src = tNode._id;
    tgt = sNode._id;
  }

  const edge = await KnowledgeEdge.findOneAndUpdate(
    { sourceNode: src, targetNode: tgt, relationshipType },
    {
      $set: {
        relationshipScope: "intra_domain",
        strength: Math.max(0, Math.min(1, Number(strength) || 0.8)),
        confidence: 1,
        evidence: cleanList(evidence, 6),
        explanation: explanation || `Manually verified ${relationshipType} relationship.`,
        generationMethod: "manually_verified",
        validationStatus: "verified",
        reviewedBy: actorId,
        reviewedAt: new Date(),
        algorithmVersion: GRAPH_ALGORITHM_VERSION,
      },
    },
    { upsert: true, new: true }
  ).lean();

  invalidateKnowledgeGraphCache();
  return edge;
}

export async function reviewKnowledgeEdge(
  edgeId,
  { validationStatus, relationshipType, strength, reviewComments, evidence, actorId }
) {
  const existing = await KnowledgeEdge.findById(edgeId).lean();
  if (!existing) return null;

  const nextStatus = ["verified", "rejected", "pending_review"].includes(validationStatus)
    ? validationStatus
    : existing.validationStatus;

  const update = {
    validationStatus: nextStatus,
    reviewedBy: actorId,
    reviewedAt: new Date(),
    previousState: {
      relationshipType: existing.relationshipType,
      strength: existing.strength,
      validationStatus: existing.validationStatus,
    },
    ...(reviewComments ? { reviewComments: String(reviewComments).slice(0, 500) } : {}),
    ...(relationshipType && RELATIONSHIP_TYPES.includes(relationshipType)
      ? { relationshipType }
      : {}),
    ...(strength !== undefined
      ? { strength: Math.max(0, Math.min(1, Number(strength) || existing.strength)) }
      : {}),
    ...(Array.isArray(evidence) ? { evidence: cleanList(evidence, 6) } : {}),
  };

  // Dependency relationships cannot remain automatically_generated without review
  if (DEPENDENCY_RELATIONSHIPS.has(update.relationshipType) && nextStatus === "automatically_generated") {
    update.validationStatus = "pending_review";
  }

  const updated = await KnowledgeEdge.findByIdAndUpdate(
    edgeId,
    { $set: update },
    { new: true }
  )
    .populate("sourceNode", "name nodeType entityId")
    .populate("targetNode", "name nodeType entityId")
    .lean();

  invalidateKnowledgeGraphCache();
  return updated;
}

export async function rebuildKnowledgeGraph({ batchSize = 20, force = false } = {}) {
  const safeBatch = Math.min(Math.max(parseInt(batchSize, 10) || 20, 1), 100);
  const verified = await Problem.find({
    verificationStatus: "verified",
    isDeleted: false,
    isRejected: { $ne: true },
  })
    .select("_id")
    .sort({ updatedAt: -1 })
    .limit(safeBatch)
    .lean();

  let synced = 0;
  let skipped = 0;
  let edgesCreated = 0;

  for (const p of verified) {
    const res = await syncProblemToKnowledgeGraph(p._id, { force });
    if (res.ok) {
      if (res.skipped) skipped++;
      else {
        synced++;
        edgesCreated += res.edgesCreated || 0;
      }
    }
  }

  return {
    processed: verified.length,
    synced,
    skipped,
    edgesCreated,
    algorithmVersion: GRAPH_ALGORITHM_VERSION,
  };
}

export async function getGraphHealthSummary() {
  const [
    totalNodes,
    totalEdges,
    verifiedEdges,
    pendingEdges,
    rejectedEdges,
    crossDomainEdges,
    problemNodes,
    activeEdgeNodes,
    latestEdge,
  ] = await Promise.all([
    KnowledgeNode.countDocuments({ status: "active" }),
    KnowledgeEdge.countDocuments(),
    KnowledgeEdge.countDocuments({ validationStatus: "verified" }),
    KnowledgeEdge.countDocuments({ validationStatus: "pending_review" }),
    KnowledgeEdge.countDocuments({ validationStatus: "rejected" }),
    KnowledgeEdge.countDocuments({
      relationshipScope: { $in: ["cross_domain", "interdisciplinary"] },
      validationStatus: { $ne: "rejected" },
    }),
    KnowledgeNode.countDocuments({ nodeType: "problem", status: "active" }),
    KnowledgeEdge.distinct("sourceNode", { validationStatus: { $ne: "rejected" } }),
    KnowledgeEdge.findOne().sort({ updatedAt: -1 }).select("updatedAt").lean(),
  ]);

  const activeSet = new Set(activeEdgeNodes.map(String));
  const allProblemNodeIds = await KnowledgeNode.find({ nodeType: "problem", status: "active" })
    .select("_id")
    .lean();
  const isolatedProblems = allProblemNodeIds.filter((n) => !activeSet.has(String(n._id))).length;

  return {
    totalNodes,
    totalEdges,
    verifiedRelationships: verifiedEdges,
    pendingRelationships: pendingEdges,
    rejectedRelationships: rejectedEdges,
    crossDomainRelationships: crossDomainEdges,
    activeProblemNodes: problemNodes,
    isolatedProblems,
    lastSynchronizedAt: latestEdge?.updatedAt || null,
    algorithmVersion: GRAPH_ALGORITHM_VERSION,
  };
}
