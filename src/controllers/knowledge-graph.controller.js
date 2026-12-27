import mongoose from "mongoose";
import { KnowledgeEdge } from "../models/knowledge-edge.models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import { extractComplexRelationshipsWithAI } from "../utils/knowledge-graph-ai.service.js";
import { runKnowledgeGraphEvaluation } from "../utils/knowledge-graph-evaluation.service.js";
import {
  createManualRelationship,
  findProblemPaths,
  getCrossDomainConnections,
  getGraphHealthSummary,
  getProblemNeighborhood,
  getProblemsByTechnology,
  rebuildKnowledgeGraph,
  reviewKnowledgeEdge,
  searchKnowledgeNodes,
} from "../utils/knowledge-graph.service.js";

export const getProblemGraph = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!mongoose.isValidObjectId(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const relationshipTypes = req.query.relationshipTypes
    ? String(req.query.relationshipTypes).split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const nodeTypes = req.query.nodeTypes
    ? String(req.query.nodeTypes).split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  const graph = await getProblemNeighborhood(problemId, {
    depth: req.query.depth || 1,
    minStrength: req.query.minStrength || 0,
    relationshipTypes,
    nodeTypes,
    limitNodes: req.query.limit || 30,
  });

  if (!graph) {
    throw new ApiError(404, "Verified problem not found in knowledge graph");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, graph, "Problem knowledge graph fetched successfully"));
});

export const getProblemGraphNeighbors = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!mongoose.isValidObjectId(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const graph = await getProblemNeighborhood(problemId, {
    depth: req.query.depth || 1,
    minStrength: req.query.minStrength || 0,
    limitNodes: req.query.limit || 25,
  });

  if (!graph) {
    throw new ApiError(404, "Verified problem not found in knowledge graph");
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        centerNode: graph.centerNode,
        nodes: graph.nodes.filter((n) => n.id !== graph.centerNode),
        edges: graph.edges,
      },
      "Problem neighbors fetched successfully"
    )
  );
});

export const getProblemGraphRelationships = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!mongoose.isValidObjectId(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const graph = await getProblemNeighborhood(problemId, {
    depth: 1,
    minStrength: req.query.minStrength || 0,
  });
  if (!graph) {
    throw new ApiError(404, "Verified problem not found in knowledge graph");
  }

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const relationships = graph.edges.map((e) => ({
    ...e,
    sourceNode: nodeMap.get(e.source) || null,
    targetNode: nodeMap.get(e.target) || null,
  }));

  return res
    .status(200)
    .json(new ApiResponse(200, { relationships }, "Problem relationships fetched successfully"));
});

export const getProblemGraphPaths = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!mongoose.isValidObjectId(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const result = await findProblemPaths(problemId, {
    maxHops: req.query.maxHops || 2,
    limit: req.query.limit || 10,
  });
  if (!result) {
    throw new ApiError(404, "Verified problem not found in knowledge graph");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, result, "Graph relationship paths fetched successfully"));
});

export const searchGraphNodes = asyncHandler(async (req, res) => {
  const result = await searchKnowledgeNodes({
    query: req.query.q || req.query.search || "",
    nodeType: req.query.nodeType || "",
    page: req.query.page,
    limit: req.query.limit,
  });
  return res
    .status(200)
    .json(new ApiResponse(200, result, "Knowledge graph nodes fetched successfully"));
});

export const listCrossDomainGraph = asyncHandler(async (req, res) => {
  const result = await getCrossDomainConnections({
    page: req.query.page,
    limit: req.query.limit,
  });
  return res
    .status(200)
    .json(new ApiResponse(200, result, "Cross-domain connections fetched successfully"));
});

export const listProblemsForTechnology = asyncHandler(async (req, res) => {
  const result = await getProblemsByTechnology(req.params.technologyId, {
    page: req.query.page,
    limit: req.query.limit,
  });
  return res
    .status(200)
    .json(new ApiResponse(200, result, "Technology-linked problems fetched successfully"));
});

export const createManualGraphRelationship = asyncHandler(async (req, res) => {
  const {
    sourceProblemId,
    targetProblemId,
    relationshipType,
    strength,
    evidence,
    explanation,
  } = req.body ?? {};

  if (!mongoose.isValidObjectId(sourceProblemId) || !mongoose.isValidObjectId(targetProblemId)) {
    throw new ApiError(400, "Valid sourceProblemId and targetProblemId are required");
  }
  if (String(sourceProblemId) === String(targetProblemId)) {
    throw new ApiError(400, "Cannot create a self-referencing relationship");
  }

  let edge;
  try {
    edge = await createManualRelationship({
      sourceProblemId,
      targetProblemId,
      relationshipType,
      strength,
      evidence,
      explanation,
      actorId: req.user._id,
    });
  } catch (err) {
    throw new ApiError(400, err.message || "Invalid relationship payload");
  }

  if (!edge) {
    throw new ApiError(404, "One or both verified problems were not found");
  }

  return res
    .status(201)
    .json(new ApiResponse(201, edge, "Manual relationship created successfully"));
});

export const reviewGraphRelationship = asyncHandler(async (req, res) => {
  const { relationshipId } = req.params;
  if (!mongoose.isValidObjectId(relationshipId)) {
    throw new ApiError(400, "Invalid relationship id");
  }

  const { validationStatus, relationshipType, strength, reviewComments, evidence } = req.body ?? {};
  if (
    validationStatus &&
    !["verified", "rejected", "pending_review"].includes(validationStatus)
  ) {
    throw new ApiError(400, "validationStatus must be verified, rejected, or pending_review");
  }

  const updated = await reviewKnowledgeEdge(relationshipId, {
    validationStatus,
    relationshipType,
    strength,
    reviewComments,
    evidence,
    actorId: req.user._id,
  });
  if (!updated) {
    throw new ApiError(404, "Knowledge graph relationship not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, updated, "Relationship review saved successfully"));
});

export const listGraphEdgesForReview = asyncHandler(async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  const filter = {};
  if (req.query.validationStatus && req.query.validationStatus !== "all") {
    filter.validationStatus = req.query.validationStatus;
  }
  if (req.query.relationshipType) {
    filter.relationshipType = req.query.relationshipType;
  }

  const [edges, total] = await Promise.all([
    KnowledgeEdge.find(filter)
      .populate("sourceNode", "name nodeType entityId metadata")
      .populate("targetNode", "name nodeType entityId metadata")
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    KnowledgeEdge.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      { edges, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } },
      "Knowledge graph edges fetched successfully"
    )
  );
});

export const triggerAIRelationshipExtraction = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  const { candidateProblemIds = [] } = req.body ?? {};
  if (!mongoose.isValidObjectId(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const outcome = await extractComplexRelationshipsWithAI(problemId, candidateProblemIds, {
    actorId: req.user._id,
  });
  return res
    .status(200)
    .json(new ApiResponse(200, outcome, "AI relationship extraction completed"));
});

export const rebuildGraph = asyncHandler(async (req, res) => {
  const result = await rebuildKnowledgeGraph({
    batchSize: req.body?.batchSize || 20,
    force: Boolean(req.body?.force),
  });
  return res
    .status(200)
    .json(new ApiResponse(200, result, "Knowledge graph synchronization completed"));
});

export const getGraphHealth = asyncHandler(async (_req, res) => {
  const health = await getGraphHealthSummary();
  return res
    .status(200)
    .json(new ApiResponse(200, health, "Knowledge graph health fetched successfully"));
});

export const evaluateGraph = asyncHandler(async (req, res) => {
  const { groundTruthPairs, threshold, ablation } = req.body ?? {};
  if (!Array.isArray(groundTruthPairs) || groundTruthPairs.length === 0) {
    throw new ApiError(400, "groundTruthPairs must be a non-empty array");
  }
  const report = await runKnowledgeGraphEvaluation({
    groundTruthPairs,
    threshold,
    ablation,
  });
  return res
    .status(200)
    .json(new ApiResponse(200, report, "Knowledge graph evaluation completed"));
});
