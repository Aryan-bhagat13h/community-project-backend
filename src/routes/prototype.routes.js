import { Router } from "express";
import {
  createPrototype,
  updatePrototype,
  deletePrototype,
  getPrototype,
  getMyPrototypes,
  getProjectPrototypes,
  uploadPrototypeAttachment,
  deletePrototypeAttachment,
  submitPrototype,
  getPrototypeStatus,
  getPrototypeFeedback,
  resubmitPrototype,
  getPrototypeVersionHistory,
} from "../controllers/prototype.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToStudent } from "../middlewares/role.middleware.js";
import { uploadAttachments } from "../utils/attachmentUpload.middleware.js";

const router = Router();

router.post("/projects/:projectId/prototypes", verifyJwt, restrictedToStudent, createPrototype);
router.get("/projects/:projectId/prototypes", verifyJwt, getProjectPrototypes);

router.get("/prototypes/my", verifyJwt, restrictedToStudent, getMyPrototypes);

router.get("/prototypes/:prototypeId", verifyJwt, getPrototype);
router.patch("/prototypes/:prototypeId", verifyJwt, restrictedToStudent, updatePrototype);
router.delete("/prototypes/:prototypeId", verifyJwt, restrictedToStudent, deletePrototype);

router.post(
  "/prototypes/:prototypeId/attachments",
  verifyJwt,
  restrictedToStudent,
  uploadAttachments.array("files", 5),
  uploadPrototypeAttachment
);
router.delete(
  "/prototypes/:prototypeId/attachments/:attachmentId",
  verifyJwt,
  restrictedToStudent,
  deletePrototypeAttachment
);

router.post("/prototypes/:prototypeId/submit", verifyJwt, restrictedToStudent, submitPrototype);
router.post("/prototypes/:prototypeId/resubmit", verifyJwt, restrictedToStudent, resubmitPrototype);

router.get("/prototypes/:prototypeId/status", verifyJwt, getPrototypeStatus);
router.get("/prototypes/:prototypeId/feedback", verifyJwt, getPrototypeFeedback);
router.get("/prototypes/:prototypeId/history", verifyJwt, getPrototypeVersionHistory);

export default router;