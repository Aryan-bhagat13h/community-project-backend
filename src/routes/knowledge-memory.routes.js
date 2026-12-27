import { Router } from "express";
import {
  analyzeSolutionAttempt,
  compareAttempt,
  createLessonLearned,
  createSolutionAttempt,
  evaluateKnowledgeMemory,
  getFailureInsights,
  getMemoryStatistics,
  getProblemAttempts,
  getProblemLessons,
  getProjectAttempts,
  getSolutionAttemptById,
  listAttemptsForReview,
  reviewSolutionAttempt,
  searchMemory,
  submitSolutionAttempt,
  updateSolutionAttempt,
} from "../controllers/knowledge-memory.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { authorizeRoles, restrictedToAdmin } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt);

// Search & Statistics
router.get("/search", searchMemory);
router.get("/statistics", getMemoryStatistics);
router.get("/review-queue", authorizeRoles("faculty", "admin"), listAttemptsForReview);
router.post("/evaluate", restrictedToAdmin, evaluateKnowledgeMemory);

// Lessons Learned
router.post("/lessons", createLessonLearned);

// Project & Problem scoped reads
router.get("/projects/:projectId/attempts", getProjectAttempts);
router.get("/problems/:problemId/attempts", getProblemAttempts);
router.get("/problems/:problemId/lessons", getProblemLessons);
router.get("/problems/:problemId/failure-insights", getFailureInsights);

// Solution Attempts lifecycle
router.post("/attempts", createSolutionAttempt);
router.get("/attempts/:id", getSolutionAttemptById);
router.patch("/attempts/:id", updateSolutionAttempt);
router.post("/attempts/:id/submit", submitSolutionAttempt);
router.patch("/attempts/:id/review", authorizeRoles("faculty", "admin"), reviewSolutionAttempt);
router.post("/attempts/:id/analyze", analyzeSolutionAttempt);
router.post("/attempts/:id/compare", compareAttempt);

export default router;
