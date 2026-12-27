import { Router } from "express";
import {
  addClaim,
  addExperiment,
  addHypothesis,
  analyzeEvidenceAI,
  attachExperimentEvidence,
  createOrGetValidation,
  getValidationReport,
  listProjectValidationVersions,
  submitExpertReview,
  updateTraceabilityAndMeta,
  updateValidationStatus,
} from "../controllers/validation.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { authorizeRoles } from "../middlewares/role.middleware.js";
import { uploadAttachments } from "../utils/attachmentUpload.middleware.js";

const router = Router();
router.use(verifyJwt);

// Validation workspace & version management
router.post("/projects/:projectId", createOrGetValidation);
router.get("/projects/:projectId/versions", listProjectValidationVersions);

// Traceability, reproducibility, status & report
router.patch("/:validationId/traceability", updateTraceabilityAndMeta);
router.patch("/:validationId/status", updateValidationStatus);
router.get("/:validationId/report", getValidationReport);

// Hypotheses, experiments & evidence provenance
router.post("/:validationId/hypotheses", addHypothesis);
router.post("/:validationId/experiments", addExperiment);
router.post("/experiments/:experimentId/evidence", uploadAttachments.single("file"), attachExperimentEvidence);

// Claims, expert reviews (no self-approval) & controlled AI analysis
router.post("/:validationId/claims", addClaim);
router.post("/:validationId/reviews", authorizeRoles("faculty", "admin"), submitExpertReview);
router.post("/:validationId/analyze-ai", analyzeEvidenceAI);

export default router;
