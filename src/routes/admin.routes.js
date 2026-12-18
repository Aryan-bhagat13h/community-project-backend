import { Router } from "express";
import {
  createAdminProfile,
  updateAdminProfile,
  changeAdminType,
} from "../controllers/admin-profile.controller.js";
import {
  getAllProblems,
  updateVerificationStatus,
  rejectProblem,
  setSeverityUrgency,
  autoVerifyProblem,
  autoVerifyPendingBatch,
} from "../controllers/admin-problem-controller.js";
import {
  listUsers,
  getUserDetails,
  updateUserStatus,
  listFacultyProfiles,
  verifyFacultyProfile,
  listReporterProfiles,
  verifyReporterProfile,
  listAllProjects,
  getProjectDetails,
  adminUpdateProjectStatus,
  listAllProposals,
  getDashboardStats,
  getPlatformAnalytics,
  getAuditLogs,
  getActivityHistory,
} from "../controllers/admin-platform.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToAdmin } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt, restrictedToAdmin);

// Admin Profile
router.post("/", createAdminProfile);
router.patch("/me", updateAdminProfile);
router.patch("/:userId/type", changeAdminType);

// Admin Problem Moderation
router.get("/problems", getAllProblems);
router.post("/problems/auto-verify", autoVerifyPendingBatch);
router.post("/problems/:problemId/auto-verify", autoVerifyProblem);
router.patch("/problems/:problemId/status", updateVerificationStatus);
router.patch("/problems/:problemId/reject", rejectProblem);
router.patch("/problems/:problemId/severity-urgency", setSeverityUrgency);

// User Management
router.get("/users", listUsers);
router.get("/users/:userId", getUserDetails);
router.patch("/users/:userId/status", updateUserStatus);

// Faculty & Reporter Verification
router.get("/verifications/faculty", listFacultyProfiles);
router.patch("/verifications/faculty/:facultyId", verifyFacultyProfile);
router.get("/verifications/reporters", listReporterProfiles);
router.patch("/verifications/reporters/:reporterId", verifyReporterProfile);

// Project & Proposal Oversight
router.get("/projects", listAllProjects);
router.get("/projects/:projectId", getProjectDetails);
router.patch("/projects/:projectId/status", adminUpdateProjectStatus);
router.get("/proposals", listAllProposals);

// Dashboard Statistics & Analytics
router.get("/dashboard/stats", getDashboardStats);
router.get("/dashboard/analytics", getPlatformAnalytics);

// Audit Logs & Activity History
router.get("/audit-logs", getAuditLogs);
router.get("/activity", getActivityHistory);

export default router;
