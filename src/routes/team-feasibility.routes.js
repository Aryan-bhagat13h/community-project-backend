import { Router } from "express";
import {
  analyzeTeamCoverage,
  assessProjectFeasibility,
  compareFormationProposals,
  convertRiskToWorkspaceTask,
  createFormationProposal,
  createProjectRisk,
  extractRequirementsAI,
  getProblemRequirements,
  getProjectFeasibilityHistory,
  listProjectRisks,
  recommendCandidates,
  submitFacultyFeasibilityReview,
  updateMyCapabilities,
  upsertProblemRequirements,
  verifyStudentSkill,
} from "../controllers/team-feasibility.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { authorizeRoles } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt);

// Problem requirements
router.get("/problems/:problemId/requirements", getProblemRequirements);
router.put("/problems/:problemId/requirements", upsertProblemRequirements);
router.post("/problems/:problemId/requirements/extract", extractRequirementsAI);

// Student capabilities
router.patch("/capabilities/me", updateMyCapabilities);
router.patch(
  "/capabilities/:studentUserId/verify-skill",
  authorizeRoles("faculty", "admin"),
  verifyStudentSkill
);

// Team formation & comparison
router.get("/problems/:problemId/candidates", recommendCandidates);
router.post("/teams/analyze-coverage", analyzeTeamCoverage);
router.post("/proposals", createFormationProposal);
router.post("/proposals/compare", compareFormationProposals);

// Project feasibility assessments
router.post("/projects/:projectId/assess", assessProjectFeasibility);
router.get("/projects/:projectId/assessments", getProjectFeasibilityHistory);
router.post(
  "/assessments/:id/review",
  authorizeRoles("faculty", "admin"),
  submitFacultyFeasibilityReview
);

// Risk management & Stage 7 task integration
router.get("/projects/:projectId/risks", listProjectRisks);
router.post("/projects/:projectId/risks", createProjectRisk);
router.post("/risks/:riskId/convert-to-task", convertRiskToWorkspaceTask);

export default router;
