import { Router } from "express";
import {
  getAllTestReports,
  getTestReportDetails,
  assignTestReviewer,
  reassignTestReviewer,
  getTestingStatistics,
} from "../controllers/test-admin.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToAdmin } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt, restrictedToAdmin);

router.get("/", getAllTestReports);
router.get("/statistics", getTestingStatistics);
router.get("/:testReportId", getTestReportDetails);
router.post("/:testReportId/assign-reviewer", assignTestReviewer);
router.post("/:testReportId/reassign-reviewer", reassignTestReviewer);

export default router;
