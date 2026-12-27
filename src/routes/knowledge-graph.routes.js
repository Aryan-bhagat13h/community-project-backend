import { Router } from "express";
import {
  createManualGraphRelationship,
  evaluateGraph,
  getGraphHealth,
  getProblemGraph,
  getProblemGraphNeighbors,
  getProblemGraphPaths,
  getProblemGraphRelationships,
  listCrossDomainGraph,
  listGraphEdgesForReview,
  listProblemsForTechnology,
  rebuildGraph,
  reviewGraphRelationship,
  searchGraphNodes,
  triggerAIRelationshipExtraction,
} from "../controllers/knowledge-graph.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { authorizeRoles, restrictedToAdmin } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt);

// Discovery & Exploration (all authenticated roles)
router.get("/search", searchGraphNodes);
router.get("/cross-domain", listCrossDomainGraph);
router.get("/technologies/:technologyId/problems", listProblemsForTechnology);
router.get("/problems/:problemId", getProblemGraph);
router.get("/problems/:problemId/neighbors", getProblemGraphNeighbors);
router.get("/problems/:problemId/relationships", getProblemGraphRelationships);
router.get("/problems/:problemId/paths", getProblemGraphPaths);

// Validation & Curation (Admin & Faculty)
router.get("/edges", authorizeRoles("admin", "faculty"), listGraphEdgesForReview);
router.post("/relationships", authorizeRoles("admin", "faculty"), createManualGraphRelationship);
router.patch(
  "/relationships/:relationshipId/review",
  authorizeRoles("admin", "faculty"),
  reviewGraphRelationship
);
router.post(
  "/problems/:problemId/extract-ai",
  authorizeRoles("admin", "faculty"),
  triggerAIRelationshipExtraction
);

// Administration & Research Evaluation (Admin only)
router.post("/rebuild", restrictedToAdmin, rebuildGraph);
router.get("/health", restrictedToAdmin, getGraphHealth);
router.post("/evaluate", restrictedToAdmin, evaluateGraph);

export default router;
