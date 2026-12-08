import mongoose from "mongoose";
import { asyncHandler } from "../utils/async-handler.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { User } from "../models/user.models.js";
import { Profile } from "../models/profile.models.js";
import { FacultyProfile } from "../models/faculty-profile.models.js";
import { ReporterProfile } from "../models/reporter-profile.models.js";
import { Problem } from "../models/problem.models.js";
import { Team } from "../models/team-models.js";
import { Project, PROJECT_STATUSES } from "../models/project.models.js";
import { Proposal } from "../models/proposal.models.js";
import { Prototype } from "../models/prototype.models.js";
import { TestReport } from "../models/test-report.models.js";
import { FinalReport } from "../models/final-report.models.js";
import { Notification } from "../models/notification.models.js";
import { AuditLog, PLATFORM_AUDIT_ACTIONS } from "../models/audit-log.models.js";
import { PrototypeAuditLog } from "../models/prototype-auditlog.models.js";
import { ROLE_PROFILE_MODEL } from "../models/role-profile.models.js";
import { recordAuditLog } from "../utils/audit-log.service.js";
import { updateProjectLifecycle } from "../utils/project-lifecycle.js";
import { notifyUsers, getTeamRecipientIds, getTeamMentorUserId } from "../utils/notification.service.js";

const VALID_ROLES = ["student", "faculty", "admin", "reporter"];
const VERIFICATION_STATUSES = ["pending", "verified", "rejected"];
const PROPOSAL_STATUSES = ["draft", "submitted", "under_review", "needs_revision", "approved", "rejected"];

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const parsePagination = (query, defaultLimit = 20, maxLimit = 100) => {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || defaultLimit, 1), maxLimit);
  return { page, limit, skip: (page - 1) * limit };
};

const toCountMap = (rows, key = "_id") =>
  rows.reduce((acc, row) => {
    if (row[key] !== undefined && row[key] !== null) {
      acc[String(row[key])] = row.count;
    }
    return acc;
  }, {});

const parseDateRange = (q) => {
  const range = {};
  if (q.from) {
    const from = new Date(String(q.from));
    if (Number.isNaN(from.getTime())) throw new ApiError(400, "from must be a valid date");
    range.$gte = from;
  }
  if (q.to) {
    const to = new Date(String(q.to));
    if (Number.isNaN(to.getTime())) throw new ApiError(400, "to must be a valid date");
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.to))) to.setUTCHours(23, 59, 59, 999);
    range.$lte = to;
  }
  return Object.keys(range).length ? range : undefined;
};

// -------------------- User Management --------------------

const listUsers = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const filter = {};

  if (req.query.role) {
    const role = String(req.query.role).toLowerCase();
    if (!VALID_ROLES.includes(role)) {
      throw new ApiError(400, `role must be one of: ${VALID_ROLES.join(", ")}`);
    }
    filter.role = role;
  }

  if (req.query.isActive === "true") filter.isActive = { $ne: false };
  if (req.query.isActive === "false") filter.isActive = false;

  if (req.query.search && String(req.query.search).trim()) {
    const pattern = new RegExp(escapeRegex(String(req.query.search).trim()), "i");
    filter.$or = [{ fullname: pattern }, { username: pattern }, { email: pattern }];
  }

  const [users, total] = await Promise.all([
    User.find(filter)
      .select("fullname username email role isActive createdAt updatedAt")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        users,
        pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
      },
      "Users fetched successfully"
    )
  );
});

const getUserDetails = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError(400, "Invalid user id");
  }

  const user = await User.findById(userId)
    .select("fullname username email role isActive createdAt updatedAt")
    .lean();
  if (!user) {
    throw new ApiError(404, "User not found");
  }

  const profile = await Profile.findOne({ user: user._id }).populate("roleProfile").lean();

  return res
    .status(200)
    .json(new ApiResponse(200, { user, profile: profile || null }, "User details fetched successfully"));
});

const updateUserStatus = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError(400, "Invalid user id");
  }
  if (String(userId) === String(req.user._id)) {
    throw new ApiError(400, "You cannot change your own active status");
  }

  const { isActive, reason } = req.body ?? {};
  if (typeof isActive !== "boolean") {
    throw new ApiError(400, "isActive must be a boolean");
  }

  const user = await User.findByIdAndUpdate(
    userId,
    { $set: { isActive } },
    { new: true }
  ).select("fullname username email role isActive");

  if (!user) {
    throw new ApiError(404, "User not found");
  }

  await recordAuditLog({
    req,
    action: isActive ? "user_activated" : "user_deactivated",
    targetModel: "User",
    targetId: user._id,
    summary: `User ${user.username} (${user.role}) ${isActive ? "activated" : "deactivated"}`,
    details: { isActive, ...(reason ? { reason: String(reason).trim() } : {}) },
  });

  return res
    .status(200)
    .json(new ApiResponse(200, user, `User ${isActive ? "activated" : "deactivated"} successfully`));
});

// -------------------- Faculty & Reporter Verification --------------------

const listPendingOrAllProfiles = async (Model, roleModelName, req, res, label) => {
  const { page, limit, skip } = parsePagination(req.query);
  const filter = {};

  if (req.query.verificationStatus) {
    const status = String(req.query.verificationStatus);
    if (!VERIFICATION_STATUSES.includes(status)) {
      throw new ApiError(400, `verificationStatus must be one of: ${VERIFICATION_STATUSES.join(", ")}`);
    }
    filter.verificationStatus = status;
  }

  const [roleProfiles, total] = await Promise.all([
    Model.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Model.countDocuments(filter),
  ]);

  const baseProfiles = await Profile.find({
    roleProfile: { $in: roleProfiles.map((p) => p._id) },
    roleProfileModel: roleModelName,
  })
    .select("user roleProfile phone")
    .populate("user", "fullname username email isActive")
    .lean();

  const userByRoleProfile = new Map(baseProfiles.map((p) => [String(p.roleProfile), p.user]));
  const items = roleProfiles.map((rp) => ({
    ...rp,
    user: userByRoleProfile.get(String(rp._id)) ?? null,
  }));

  const totalPages = Math.ceil(total / limit);
  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profiles: items,
        pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
      },
      `${label} profiles fetched successfully`
    )
  );
};

const verifyRoleProfile = async ({
  Model,
  roleModelName,
  profileId,
  req,
  res,
  label,
  actionPrefix,
}) => {
  if (!mongoose.isValidObjectId(profileId)) {
    throw new ApiError(400, `Invalid ${label.toLowerCase()} profile id`);
  }

  const { verificationStatus, note } = req.body ?? {};
  if (!VERIFICATION_STATUSES.includes(verificationStatus)) {
    throw new ApiError(400, `verificationStatus must be one of: ${VERIFICATION_STATUSES.join(", ")}`);
  }

  const set = { verificationStatus };
  if (verificationStatus === "verified") {
    set.verifiedBy = req.user._id;
    set.verifiedAt = new Date();
  }

  const updated = await Model.findByIdAndUpdate(profileId, { $set: set }, { new: true });
  if (!updated) {
    throw new ApiError(404, `${label} profile not found`);
  }

  const baseProfile = await Profile.findOne({
    roleProfile: updated._id,
    roleProfileModel: roleModelName,
  }).select("user");

  const action =
    verificationStatus === "verified"
      ? `${actionPrefix}_verified`
      : verificationStatus === "rejected"
        ? `${actionPrefix}_rejected`
        : `${actionPrefix}_status_updated`;

  await recordAuditLog({
    req,
    action,
    targetModel: roleModelName,
    targetId: updated._id,
    summary: `${label} profile marked as ${verificationStatus}`,
    details: { verificationStatus, ...(note ? { note: String(note).trim() } : {}) },
  });

  if (baseProfile?.user) {
    await notifyUsers({
      recipientIds: [baseProfile.user],
      senderId: req.user._id,
      type: "general",
      title: `${label} Verification ${verificationStatus === "verified" ? "Approved" : verificationStatus === "rejected" ? "Rejected" : "Updated"}`,
      message: `Your ${label.toLowerCase()} profile verification status is now: ${verificationStatus}.${note ? ` Note: ${String(note).trim()}` : ""}`,
      relatedModel: roleModelName,
      relatedId: updated._id,
      sendEmail: true,
      emailSubject: `${label} Profile Verification Update: ${verificationStatus}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, updated, `${label} verification status updated successfully`));
};

const listFacultyProfiles = asyncHandler((req, res) =>
  listPendingOrAllProfiles(FacultyProfile, ROLE_PROFILE_MODEL.faculty, req, res, "Faculty")
);

const verifyFacultyProfile = asyncHandler((req, res) =>
  verifyRoleProfile({
    Model: FacultyProfile,
    roleModelName: ROLE_PROFILE_MODEL.faculty,
    profileId: req.params.facultyId,
    req,
    res,
    label: "Faculty",
    actionPrefix: "faculty",
  })
);

const listReporterProfiles = asyncHandler((req, res) =>
  listPendingOrAllProfiles(ReporterProfile, ROLE_PROFILE_MODEL.reporter, req, res, "Reporter")
);

const verifyReporterProfile = asyncHandler((req, res) =>
  verifyRoleProfile({
    Model: ReporterProfile,
    roleModelName: ROLE_PROFILE_MODEL.reporter,
    profileId: req.params.reporterId,
    req,
    res,
    label: "Reporter",
    actionPrefix: "reporter",
  })
);

// -------------------- Project & Proposal Oversight --------------------

const listAllProjects = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const filter = {};

  if (req.query.status) {
    const status = String(req.query.status);
    if (!PROJECT_STATUSES.includes(status)) {
      throw new ApiError(400, `status must be one of: ${PROJECT_STATUSES.join(", ")}`);
    }
    filter.status = status;
  }

  if (req.query.search && String(req.query.search).trim()) {
    const pattern = new RegExp(escapeRegex(String(req.query.search).trim()), "i");
    filter.$or = [{ projectName: pattern }, { objective: pattern }];
  }

  const [projects, total] = await Promise.all([
    Project.find(filter)
      .populate("team", "name")
      .populate("problem", "title category severity")
      .populate("createdBy", "fullname username")
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Project.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit);
  return res.status(200).json(
    new ApiResponse(
      200,
      {
        projects,
        pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
      },
      "Projects fetched successfully"
    )
  );
});

const adminUpdateProjectStatus = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!mongoose.isValidObjectId(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const { status, note } = req.body ?? {};
  if (!PROJECT_STATUSES.includes(status)) {
    throw new ApiError(400, `status must be one of: ${PROJECT_STATUSES.join(", ")}`);
  }

  const existing = await Project.findById(projectId).select("projectName status team");
  if (!existing) {
    throw new ApiError(404, "Project not found");
  }

  const updated = await updateProjectLifecycle(
    projectId,
    status,
    req.user._id,
    note || `Status updated to ${status} by admin`
  );

  await recordAuditLog({
    req,
    action: "project_status_updated",
    targetModel: "Project",
    targetId: existing._id,
    summary: `Project "${existing.projectName}" status changed from ${existing.status} to ${status}`,
    details: { from: existing.status, to: status, ...(note ? { note: String(note).trim() } : {}) },
  });

  const [teamRecipients, mentorUserId] = await Promise.all([
    getTeamRecipientIds(existing.team),
    getTeamMentorUserId(existing.team),
  ]);
  const recipients = [...new Set([...teamRecipients, ...(mentorUserId ? [mentorUserId] : [])])];

  if (recipients.length > 0) {
    await notifyUsers({
      recipientIds: recipients,
      senderId: req.user._id,
      type: "general",
      title: "Project Status Updated by Admin",
      message: `Project "${existing.projectName}" status was updated to "${status.replace(/_/g, " ")}".${note ? ` Note: ${String(note).trim()}` : ""}`,
      relatedModel: "Project",
      relatedId: existing._id,
      sendEmail: true,
      emailSubject: `Project Status Update: ${existing.projectName}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, updated, "Project status updated successfully"));
});

const listAllProposals = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const filter = {};

  if (req.query.status) {
    const status = String(req.query.status);
    if (!PROPOSAL_STATUSES.includes(status)) {
      throw new ApiError(400, `status must be one of: ${PROPOSAL_STATUSES.join(", ")}`);
    }
    filter.status = status;
  }

  const [proposals, total] = await Promise.all([
    Proposal.find(filter)
      .select("title status project team createdBy submittedAt approvedAt rejectedAt updatedAt")
      .populate("project", "projectName status")
      .populate("team", "name")
      .populate("createdBy", "fullname username")
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Proposal.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit);
  return res.status(200).json(
    new ApiResponse(
      200,
      {
        proposals,
        pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
      },
      "Proposals fetched successfully"
    )
  );
});

// -------------------- Dashboard Statistics & Analytics --------------------

const getDashboardStats = asyncHandler(async (_req, res) => {
  const [
    userRoles,
    inactiveUsers,
    facultyVerifications,
    reporterVerifications,
    problemVerificationCounts,
    problemStatusCounts,
    problemSeverityCounts,
    problemCategoryCounts,
    totalTeams,
    projectStatusCounts,
    proposalStatusCounts,
    prototypeStatusCounts,
    flaggedPrototypes,
    testReportStatusCounts,
    testReportAvg,
    finalReportStatusCounts,
    finalReportAvg,
    totalNotifications,
    unreadNotifications,
  ] = await Promise.all([
    User.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]),
    User.countDocuments({ isActive: false }),
    FacultyProfile.aggregate([{ $group: { _id: "$verificationStatus", count: { $sum: 1 } } }]),
    ReporterProfile.aggregate([{ $group: { _id: "$verificationStatus", count: { $sum: 1 } } }]),
    Problem.aggregate([{ $match: { isDeleted: false } }, { $group: { _id: "$verificationStatus", count: { $sum: 1 } } }]),
    Problem.aggregate([{ $match: { isDeleted: false } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    Problem.aggregate([{ $match: { isDeleted: false } }, { $group: { _id: "$severity", count: { $sum: 1 } } }]),
    Problem.aggregate([{ $match: { isDeleted: false } }, { $group: { _id: "$category", count: { $sum: 1 } } }]),
    Team.countDocuments(),
    Project.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    Proposal.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    Prototype.aggregate([{ $match: { isDeleted: { $ne: true } } }, { $group: { _id: "$reviewStatus", count: { $sum: 1 } } }]),
    Prototype.countDocuments({ isDeleted: { $ne: true }, isFlagged: true }),
    TestReport.aggregate([{ $match: { isDeleted: { $ne: true } } }, { $group: { _id: "$reviewStatus", count: { $sum: 1 } } }]),
    TestReport.aggregate([
      { $match: { isDeleted: { $ne: true }, totalTests: { $gt: 0 } } },
      { $group: { _id: null, avgPassRate: { $avg: { $multiply: [{ $divide: ["$passedTests", "$totalTests"] }, 100] } } } },
    ]),
    FinalReport.aggregate([{ $match: { isDeleted: { $ne: true } } }, { $group: { _id: "$reviewStatus", count: { $sum: 1 } } }]),
    FinalReport.aggregate([
      { $match: { isDeleted: { $ne: true }, finalScore: { $ne: null } } },
      { $group: { _id: null, avgScore: { $avg: "$finalScore" } } },
    ]),
    Notification.countDocuments(),
    Notification.countDocuments({ isRead: false }),
  ]);

  const sumMap = (m) => Object.values(m).reduce((a, b) => a + b, 0);

  const usersByRole = toCountMap(userRoles);
  const facultyByStatus = toCountMap(facultyVerifications);
  const reportersByStatus = toCountMap(reporterVerifications);
  const problemsByVerification = toCountMap(problemVerificationCounts);
  const projectsByStatus = toCountMap(projectStatusCounts);
  const proposalsByStatus = toCountMap(proposalStatusCounts);
  const prototypesByStatus = toCountMap(prototypeStatusCounts);
  const testReportsByStatus = toCountMap(testReportStatusCounts);
  const finalReportsByStatus = toCountMap(finalReportStatusCounts);

  const totalUsers = sumMap(usersByRole);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        users: {
          total: totalUsers,
          active: totalUsers - inactiveUsers,
          inactive: inactiveUsers,
          byRole: usersByRole,
        },
        verifications: {
          faculty: { total: sumMap(facultyByStatus), byStatus: facultyByStatus },
          reporters: { total: sumMap(reportersByStatus), byStatus: reportersByStatus },
        },
        problems: {
          total: sumMap(problemsByVerification),
          byVerificationStatus: problemsByVerification,
          byStatus: toCountMap(problemStatusCounts),
          bySeverity: toCountMap(problemSeverityCounts),
          byCategory: toCountMap(problemCategoryCounts),
        },
        teams: { total: totalTeams },
        projects: {
          total: sumMap(projectsByStatus),
          completed: projectsByStatus.completed || 0,
          byStatus: projectsByStatus,
        },
        proposals: { total: sumMap(proposalsByStatus), byStatus: proposalsByStatus },
        prototypes: {
          total: sumMap(prototypesByStatus),
          flagged: flaggedPrototypes,
          byStatus: prototypesByStatus,
        },
        testReports: {
          total: sumMap(testReportsByStatus),
          avgPassRate: testReportAvg[0]?.avgPassRate ? Math.round(testReportAvg[0].avgPassRate * 100) / 100 : null,
          byStatus: testReportsByStatus,
        },
        finalReports: {
          total: sumMap(finalReportsByStatus),
          avgFinalScore: finalReportAvg[0]?.avgScore ? Math.round(finalReportAvg[0].avgScore * 100) / 100 : null,
          byStatus: finalReportsByStatus,
        },
        notifications: { total: totalNotifications, unread: unreadNotifications },
      },
      "Dashboard statistics fetched successfully"
    )
  );
});

const getPlatformAnalytics = asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const dailyPipeline = (match = {}) => [
    { $match: { ...match, createdAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, date: "$_id", count: 1 } },
  ];

  const [problemsTrend, projectsTrend, usersTrend, completedProjectsTrend] = await Promise.all([
    Problem.aggregate(dailyPipeline({ isDeleted: false })),
    Project.aggregate(dailyPipeline()),
    User.aggregate(dailyPipeline()),
    Project.aggregate([
      { $match: { status: "completed", completedAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$completedAt" } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, date: "$_id", count: 1 } },
    ]),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        windowDays: days,
        since,
        trends: {
          usersRegistered: usersTrend,
          problemsReported: problemsTrend,
          projectsCreated: projectsTrend,
          projectsCompleted: completedProjectsTrend,
        },
      },
      "Platform analytics fetched successfully"
    )
  );
});

// -------------------- Audit Logs & Activity History --------------------

const getAuditLogs = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, 25, 100);
  const filter = {};

  if (req.query.actor) {
    if (!mongoose.isValidObjectId(req.query.actor)) throw new ApiError(400, "Invalid actor id");
    filter.actor = req.query.actor;
  }
  if (req.query.action) {
    const action = String(req.query.action);
    if (!PLATFORM_AUDIT_ACTIONS.includes(action)) {
      throw new ApiError(400, `action must be one of: ${PLATFORM_AUDIT_ACTIONS.join(", ")}`);
    }
    filter.action = action;
  }
  if (req.query.targetModel) {
    filter.targetModel = String(req.query.targetModel).trim();
  }
  if (req.query.targetId) {
    if (!mongoose.isValidObjectId(req.query.targetId)) throw new ApiError(400, "Invalid targetId");
    filter.targetId = req.query.targetId;
  }

  const range = parseDateRange(req.query);
  if (range) filter.createdAt = range;

  const [logs, total] = await Promise.all([
    AuditLog.find(filter)
      .populate("actor", "fullname username role")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        logs,
        pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
      },
      "Audit logs fetched successfully"
    )
  );
});

const getActivityHistory = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);

  const [platformLogs, prototypeLogs, recentProjects] = await Promise.all([
    AuditLog.find()
      .populate("actor", "fullname username role")
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
    PrototypeAuditLog.find()
      .populate("actor", "fullname username role")
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
    Project.find()
      .select("projectName status lifecycleHistory updatedAt")
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean(),
  ]);

  const activities = [
    ...platformLogs.map((l) => ({
      source: "platform_audit",
      action: l.action,
      summary: l.summary,
      actor: l.actor || null,
      targetModel: l.targetModel,
      targetId: l.targetId,
      at: l.createdAt,
    })),
    ...prototypeLogs.map((l) => ({
      source: "prototype_audit",
      action: `prototype_${l.action}`,
      summary: `Prototype "${l.prototypeTitle || l.prototype}" ${l.action.replace(/_/g, " ")}`,
      actor: l.actor || null,
      targetModel: "Prototype",
      targetId: l.prototype,
      at: l.createdAt,
    })),
    ...recentProjects.flatMap((p) =>
      (p.lifecycleHistory || []).slice(-2).map((h) => ({
        source: "project_lifecycle",
        action: `project_${h.status}`,
        summary: `Project "${p.projectName}" -> ${h.status}${h.note ? `: ${h.note}` : ""}`,
        actor: h.by || null,
        targetModel: "Project",
        targetId: p._id,
        at: h.at || p.updatedAt,
      }))
    ),
  ]
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, limit);

  return res
    .status(200)
    .json(new ApiResponse(200, { activities }, "Activity history fetched successfully"));
});

export {
  listUsers,
  getUserDetails,
  updateUserStatus,
  listFacultyProfiles,
  verifyFacultyProfile,
  listReporterProfiles,
  verifyReporterProfile,
  listAllProjects,
  adminUpdateProjectStatus,
  listAllProposals,
  getDashboardStats,
  getPlatformAnalytics,
  getAuditLogs,
  getActivityHistory,
};
