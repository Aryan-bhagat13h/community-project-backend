import { Router } from "express";
import {
  addResource,
  addTaskComment,
  createMilestone,
  createSolution,
  createTask,
  deleteMessage,
  editMessage,
  generateSummary,
  getAnalytics,
  getLatestSummary,
  getOrCreateProjectWorkspace,
  listActivity,
  listMessages,
  listMilestones,
  listResources,
  listSolutions,
  listTasks,
  recordSolutionFailure,
  reviewSolution,
  sendMessage,
  togglePinMessage,
  updateMilestone,
  updateTask,
} from "../controllers/workspace.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { uploadAttachments } from "../utils/attachmentUpload.middleware.js";

const router = Router();
router.use(verifyJwt);

// Workspace bootstrap (idempotent per project)
router.post("/project/:projectId", getOrCreateProjectWorkspace);
router.get("/project/:projectId", getOrCreateProjectWorkspace);

// Discussion & real-time messages
router.get("/:workspaceId/messages", listMessages);
router.post("/:workspaceId/messages", uploadAttachments.array("attachments", 3), sendMessage);
router.patch("/:workspaceId/messages/:messageId", editMessage);
router.delete("/:workspaceId/messages/:messageId", deleteMessage);
router.patch("/:workspaceId/messages/:messageId/pin", togglePinMessage);

// Kanban tasks
router.get("/:workspaceId/tasks", listTasks);
router.post("/:workspaceId/tasks", createTask);
router.patch("/:workspaceId/tasks/:taskId", updateTask);
router.post("/:workspaceId/tasks/:taskId/comments", addTaskComment);

// Research resource library
router.get("/:workspaceId/resources", listResources);
router.post("/:workspaceId/resources", uploadAttachments.single("file"), addResource);

// Solution approaches & Stage 5 failure integration
router.get("/:workspaceId/solutions", listSolutions);
router.post("/:workspaceId/solutions", createSolution);
router.patch("/:workspaceId/solutions/:solutionId/review", reviewSolution);
router.post("/:workspaceId/solutions/:solutionId/record-failure", recordSolutionFailure);

// Milestones
router.get("/:workspaceId/milestones", listMilestones);
router.post("/:workspaceId/milestones", createMilestone);
router.patch("/:workspaceId/milestones/:milestoneId", updateMilestone);

// Activity, objective analytics, and controlled AI summary
router.get("/:workspaceId/activity", listActivity);
router.get("/:workspaceId/analytics", getAnalytics);
router.get("/:workspaceId/summary", getLatestSummary);
router.post("/:workspaceId/summary/generate", generateSummary);

export default router;
