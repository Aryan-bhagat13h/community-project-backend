import { Router } from "express";
import {
  registerProblem,
  trackProblem,
  updateProblem,
  deleteProblem,
  classifyProblemDraft,
  checkProblemDuplicates,
  searchProblemsSemantic,
  fetchRelatedProblems,
} from "../controllers/problem.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { upload } from "../middlewares/multer.middleware.js";

const router = Router();
router.use(verifyJwt);

const problemUpload = upload.fields([
  { name: "problemPhoto", maxCount: 1 },
  { name: "problemVideo", maxCount: 1 },
]);

router.get("/search", searchProblemsSemantic);
router.post("/classify", classifyProblemDraft);
router.post("/check-duplicates", checkProblemDuplicates);
router.post("/", problemUpload, registerProblem);
router.get("/:problemId/related", fetchRelatedProblems);
router.get("/:problemId", trackProblem);
router.patch("/:problemId", updateProblem);
router.delete("/:problemId", deleteProblem);

export default router;
