import { Router } from "express";
import {
  abandonProjectForContinuity,
  compareProjectGenerations,
  createHandoverDraft,
  createOrUpdateContinuity,
  createSnapshot,
  generateHandoverAI,
  getContinuationRecommendations,
  getContinuityDetails,
  getLineage,
  getRemainingWork,
  listContinuationProjects,
  listSnapshots,
  reviewContinuationRequest,
  reviewHandover,
  submitContinuationRequest,
  submitHandover,
  updateHandoverDraft,
} from "../controllers/continuity.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { authorizeRoles } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt);

// Discovery & recommendations
router.get("/projects", listContinuationProjects);
router.get("/recommendations", getContinuationRecommendations);

// Project continuity listing & details
router.post("/projects/:projectId", createOrUpdateContinuity);
router.post("/projects/:projectId/abandon", abandonProjectForContinuity);
router.get("/projects/:id", getContinuityDetails);

// Handover preparation, AI draft & review
router.post("/projects/:projectId/handover", createHandoverDraft);
router.patch("/handover/:id", updateHandoverDraft);
router.post("/handover/:id/generate", generateHandoverAI);
router.post("/handover/:id/submit", submitHandover);
router.patch("/handover/:id/review", authorizeRoles("faculty", "admin"), reviewHandover);

// Continuation requests
router.post("/:id/requests", submitContinuationRequest);
router.patch("/requests/:id/review", reviewContinuationRequest);

// Lineage, snapshots, comparison & backlog
router.get("/projects/:projectId/lineage", getLineage);
router.get("/projects/:projectId/snapshots", listSnapshots);
router.post("/projects/:projectId/snapshots", createSnapshot);
router.get("/projects/:projectId/comparison", compareProjectGenerations);
router.get("/projects/:projectId/remaining-work", getRemainingWork);

export default router;
