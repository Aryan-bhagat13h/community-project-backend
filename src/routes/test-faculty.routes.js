import { Router } from "express";
import {
  getAssignedTestReports,
  getTestDetails,
  reviewTestReport,
  approveTestReport,
  requestTestChanges,
  rejectTestReport,
  getTestReviewHistory,
} from "../controllers/test-faculty.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToFaculty } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt, restrictedToFaculty);

router.get("/", getAssignedTestReports);
router.get("/:testReportId", getTestDetails);
router.patch("/:testReportId/review", reviewTestReport);
router.post("/:testReportId/approve", approveTestReport);
router.post("/:testReportId/request-changes", requestTestChanges);
router.post("/:testReportId/reject", rejectTestReport);
router.get("/:testReportId/history", getTestReviewHistory);

export default router;
