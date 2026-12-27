import { Router } from "express";
import {
  getProblemRecommendationExplanation,
  getProblemSkillGaps,
  getRecommendedProblems,
  postRecommendationFeedback,
  refreshRecommendations,
} from "../controllers/recommendation.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToStudent } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt, restrictedToStudent);

router.get("/problems", getRecommendedProblems);
router.get("/problems/:problemId/explanation", getProblemRecommendationExplanation);
router.post("/feedback", postRecommendationFeedback);
router.get("/skill-gaps/:problemId", getProblemSkillGaps);
router.post("/refresh", refreshRecommendations);

export default router;
