import { Router } from "express";
import {
  createFinalReport,
  updateFinalReport,
  uploadFinalReportDocuments,
  deleteFinalReportDocument,
  submitFinalReport,
  resubmitFinalReport,
  getFinalReport,
  getMyFinalReports,
  getFinalReportEvaluation,
  deleteFinalReport,
} from "../controllers/final-report-student.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToStudent } from "../middlewares/role.middleware.js";
import { uploadAttachments } from "../utils/attachmentUpload.middleware.js";

const router = Router();
router.use(verifyJwt, restrictedToStudent);

router.post("/projects/:projectId", createFinalReport);
router.get("/my", getMyFinalReports);

router.get("/:finalReportId", getFinalReport);
router.patch("/:finalReportId", updateFinalReport);
router.delete("/:finalReportId", deleteFinalReport);

router.post(
  "/:finalReportId/documents",
  uploadAttachments.array("files", 5),
  uploadFinalReportDocuments
);
router.delete("/:finalReportId/documents/:documentId", deleteFinalReportDocument);

router.post("/:finalReportId/submit", submitFinalReport);
router.post("/:finalReportId/resubmit", resubmitFinalReport);

router.get("/:finalReportId/evaluation", getFinalReportEvaluation);

export default router;
