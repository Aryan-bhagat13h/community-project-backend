import { Router } from "express";
import {
  createTestReport,
  updateTestReport,
  deleteTestReport,
  getTestReport,
  getMyTestReports,
  getProjectTestReports,
  uploadTestEvidence,
  deleteTestEvidence,
  submitTestReport,
  reSubmitTestReport,
  getTestFeedback,
  getTestHistory,
} from "../controllers/test-student.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToStudent } from "../middlewares/role.middleware.js";
import { uploadAttachments } from "../utils/attachmentUpload.middleware.js";

const router = Router();
router.use(verifyJwt, restrictedToStudent);

router.post("/prototypes/:prototypeId", createTestReport);
router.get("/projects/:projectId", getProjectTestReports);
router.get("/my", getMyTestReports);

router.get("/:testReportId", getTestReport);
router.patch("/:testReportId", updateTestReport);
router.delete("/:testReportId", deleteTestReport);

router.post(
  "/:testReportId/evidence",
  uploadAttachments.array("files", 5),
  uploadTestEvidence
);
router.delete("/:testReportId/evidence/:evidenceId", deleteTestEvidence);

router.post("/:testReportId/submit", submitTestReport);
router.post("/:testReportId/resubmit", reSubmitTestReport);

router.get("/:testReportId/feedback", getTestFeedback);
router.get("/:testReportId/history", getTestHistory);

export default router;
