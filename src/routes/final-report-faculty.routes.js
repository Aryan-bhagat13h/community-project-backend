import { Router } from "express";
import {
  getAssignedFinalReports,
  getFinalReportDetails,
  startFinalReportReview,
  evaluateFinalReport,
  approveFinalReport,
  requestFinalReportChanges,
  rejectFinalReport,
  getFinalReportEvaluationHistory,
} from "../controllers/final-report-faculty.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToFaculty } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt, restrictedToFaculty);

router.get("/", getAssignedFinalReports);
router.get("/:finalReportId", getFinalReportDetails);
router.patch("/:finalReportId/review", startFinalReportReview);
router.post("/:finalReportId/evaluate", evaluateFinalReport);
router.post("/:finalReportId/approve", approveFinalReport);
router.post("/:finalReportId/request-changes", requestFinalReportChanges);
router.post("/:finalReportId/reject", rejectFinalReport);
router.get("/:finalReportId/history", getFinalReportEvaluationHistory);

export default router;
