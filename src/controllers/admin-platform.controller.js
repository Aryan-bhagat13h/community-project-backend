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
import { ProgressUpdate } from "../models/progress-update.models.js";
import { MentorshipRequest } from "../models/mentorship-request.models.js";
import { Notification } from "../models/notification.models.js";
import { AuditLog, PLATFORM_AUDIT_ACTIONS } from "../models/audit-log.models.js";
import { PrototypeAuditLog } from "../models/prototype-auditlog.models.js";
import { ROLE_PROFILE_MODEL } from "../models/role-profile.models.js";
import { recordAuditLog } from "../utils/audit-log.service.js";
import { updateProjectLifecycle } from "../utils/project-lifecycle.js";
import {
  getActiveMentorshipTeamIdsForFaculty,
  getActiveTeamCountMapForFaculties,
  getFacultyMaxTeams,
  getTeamMentorshipRecord,
} from "../utils/mentorship.service.js";
import { notifyUsers, getTeamRecipientIds, getTeamMentorUserId } from "../utils/notification.service.js";
import { getAIUsageStats } from "../utils/gemini.service.js";
import { ProblemEmbedding } from "../models/problem-embedding.models.js";
import { ProblemRelationship } from "../models/problem-relationship.models.js";
import { backfillProblemEmbeddings } from "../utils/problem-discovery.service.js";
import { runRecommendationEvaluation } from "../utils/recommendation-evaluation.service.js";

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

  let roleDetails = null;

  if (user.role === "student") {
    const teams = await Team.find({
      $or: [{ leader: user._id }, { teamMembers: user._id }],
    })
      .select("name description maxMembers leader teamMembers")
      .lean();
    const teamIds = teams.map((t) => t._id);
    const projects = teamIds.length
      ? await Project.find({ team: { $in: teamIds } })
          .select("projectName status team problem createdAt updatedAt")
          .populate("problem", "title category")
          .lean()
      : [];
    const mentorRecords = await Promise.all(teamIds.map((tid) => getTeamMentorshipRecord(tid)));
    const acceptedMentorRecord = mentorRecords.find((r) => r && r.status === "accepted") || mentorRecords.find(Boolean) || null;
    let assignedMentor = null;
    if (acceptedMentorRecord?.facultyId) {
      const [fp, fbp] = await Promise.all([
        FacultyProfile.findById(acceptedMentorRecord.facultyId).select("institution department designation").lean(),
        Profile.findOne({
          $or: [
            { roleProfile: acceptedMentorRecord.facultyId, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
            { faculty_profile: acceptedMentorRecord.facultyId },
          ],
        })
          .select("user profilePhoto")
          .populate("user", "fullname username")
          .lean(),
      ]);
      if (fp) {
        assignedMentor = {
          _id: fp._id,
          status: acceptedMentorRecord.status,
          institution: fp.institution,
          department: fp.department,
          designation: fp.designation,
          profilePhoto: fbp?.profilePhoto ?? null,
          user: fbp?.user ?? null,
        };
      }
    }
    roleDetails = { teams, projects, assignedMentor };
  } else if (user.role === "faculty" && profile?.roleProfile) {
    const fp = profile.roleProfile;
    const [activeTeamIds, pendingCount] = await Promise.all([
      getActiveMentorshipTeamIdsForFaculty(fp._id),
      MentorshipRequest.countDocuments({ faculty: fp._id, status: "pending" }),
    ]);
    const [mentoredTeams, mentoredProjects] = activeTeamIds.length
      ? await Promise.all([
          Team.find({ _id: { $in: activeTeamIds } }).select("name description maxMembers teamMembers").lean(),
          Project.find({ team: { $in: activeTeamIds } })
            .select("projectName status team createdAt updatedAt")
            .lean(),
        ])
      : [[], []];
    const maxTeams = getFacultyMaxTeams(fp);
    roleDetails = {
      mentoredTeams,
      mentoredProjects,
      activeTeamCount: activeTeamIds.length,
      maxTeams,
      remainingCapacity: Math.max(0, maxTeams - activeTeamIds.length),
      pendingRequestsCount: pendingCount,
    };
  } else if (user.role === "reporter") {
    const problems = await Problem.find({ reportedBy: user._id, isDeleted: { $ne: true } })
      .select("title category severity verificationStatus status createdAt")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();
    roleDetails = { problems };
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { user, profile: profile || null, roleDetails },
        "User details fetched successfully"
      )
    );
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

  if (req.query.team) {
    if (!mongoose.isValidObjectId(req.query.team)) {
      throw new ApiError(400, "Invalid team id");
    }
    filter.team = req.query.team;
  }

  if (req.query.category) {
    const problemIds = await Problem.distinct("_id", {
      category: new RegExp(`^${escapeRegex(String(req.query.category).trim())}$`, "i"),
      isDeleted: { $ne: true },
    });
    filter.problem = { $in: problemIds };
  }

  if (req.query.mentor) {
    if (!mongoose.isValidObjectId(req.query.mentor)) {
      throw new ApiError(400, "Invalid mentor id");
    }
    const mentorTeamIds = await getActiveMentorshipTeamIdsForFaculty(req.query.mentor);
    filter.team = filter.team ? filter.team : { $in: mentorTeamIds };
  }

  const dateRange = parseDateRange(req.query);
  if (dateRange) filter.createdAt = dateRange;

  if (req.query.search && String(req.query.search).trim()) {
    const pattern = new RegExp(escapeRegex(String(req.query.search).trim()), "i");
    filter.$or = [{ projectName: pattern }, { objective: pattern }, { projectDescription: pattern }];
  }

  const sortField = ["createdAt", "updatedAt", "status", "projectName"].includes(req.query.sortBy)
    ? req.query.sortBy
    : "updatedAt";
  const sortOrder = req.query.sortOrder === "asc" ? 1 : -1;

  const [projects, total] = await Promise.all([
    Project.find(filter)
      .populate({
        path: "team",
        select: "name leader teamMembers maxMembers",
        populate: [
          { path: "leader", select: "fullname username" },
          { path: "teamMembers", select: "fullname username" },
        ],
      })
      .populate("problem", "title category severity urgency")
      .populate("createdBy", "fullname username email")
      .sort({ [sortField]: sortOrder, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Project.countDocuments(filter),
  ]);

  const teamIds = [...new Set(projects.map((p) => p.team?._id).filter(Boolean).map(String))];
  const mentorByTeam = new Map();
  if (teamIds.length > 0) {
    const [reqDocs, legacyFaculties] = await Promise.all([
      MentorshipRequest.find({ team: { $in: teamIds }, status: "accepted" })
        .select("faculty team")
        .lean(),
      FacultyProfile.find({ requestedBy: { $in: teamIds }, isRequested: true, isRequestAccepted: true })
        .select("_id requestedBy")
        .lean(),
    ]);
    const facIds = [
      ...new Set([...reqDocs.map((r) => String(r.faculty)), ...legacyFaculties.map((f) => String(f._id))]),
    ];
    if (facIds.length > 0) {
      const [facDocs, baseProfiles] = await Promise.all([
        FacultyProfile.find({ _id: { $in: facIds } }).select("institution department designation").lean(),
        Profile.find({
          $or: [
            { roleProfile: { $in: facIds }, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
            { faculty_profile: { $in: facIds } },
          ],
        })
          .select("user roleProfile faculty_profile profilePhoto")
          .populate("user", "fullname username")
          .lean(),
      ]);
      const facMap = new Map(facDocs.map((f) => [String(f._id), f]));
      const bpMap = new Map(baseProfiles.map((bp) => [String(bp.roleProfile || bp.faculty_profile), bp]));
      const assign = (tid, fid) => {
        const f = facMap.get(String(fid));
        if (!f) return;
        const bp = bpMap.get(String(fid));
        mentorByTeam.set(String(tid), {
          _id: f._id,
          institution: f.institution,
          department: f.department,
          designation: f.designation,
          profilePhoto: bp?.profilePhoto ?? null,
          user: bp?.user ?? null,
        });
      };
      for (const f of legacyFaculties) assign(f.requestedBy, f._id);
      for (const r of reqDocs) assign(r.team, r.faculty);
    }
  }

  const enrichedProjects = projects.map((p) => ({
    ...p,
    mentor: p.team?._id ? mentorByTeam.get(String(p.team._id)) || null : null,
  }));

  const totalPages = Math.ceil(total / limit);
  return res.status(200).json(
    new ApiResponse(
      200,
      {
        projects: enrichedProjects,
        pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
      },
      "Projects fetched successfully"
    )
  );
});

const getProjectDetails = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!mongoose.isValidObjectId(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const project = await Project.findById(projectId)
    .populate("problem", "title description category severity urgency location locationType problemPhoto")
    .populate({
      path: "team",
      select: "name description leader teamMembers maxMembers",
      populate: [
        { path: "leader", select: "fullname username email" },
        { path: "teamMembers", select: "fullname username email" },
      ],
    })
    .populate("createdBy", "fullname username email")
    .lean();

  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  const [proposals, progressUpdates, prototypes, testReports, finalReports, mentorRecord] =
    await Promise.all([
      Proposal.find({ project: project._id })
        .select("title status solutionDescription createdBy submittedAt approvedAt rejectedAt updatedAt")
        .populate("createdBy", "fullname username")
        .sort({ updatedAt: -1 })
        .lean(),
      ProgressUpdate.find({ project: project._id })
        .select("title description percentComplete postedBy createdAt")
        .populate("postedBy", "fullname username")
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
      Prototype.find({ project: project._id, isRemoved: { $ne: true } })
        .select("title version type reviewStatus demoUrl repositoryUrl submittedAt reviewedAt updatedAt")
        .sort({ updatedAt: -1 })
        .lean(),
      TestReport.find({ project: project._id, isDeleted: { $ne: true } })
        .select("title reviewStatus totalTests passedTests failedTests blockedTests testingSummary testEvidence submittedAt reviewedAt updatedAt")
        .sort({ updatedAt: -1 })
        .lean(),
      FinalReport.find({ project: project._id, isDeleted: { $ne: true } })
        .select("title reviewStatus finalScore finalGrade executiveSummary documents submittedAt evaluatedAt updatedAt")
        .sort({ updatedAt: -1 })
        .lean(),
      project.team?._id ? getTeamMentorshipRecord(project.team._id) : Promise.resolve(null),
    ]);

  let mentor = null;
  if (mentorRecord?.facultyId) {
    const [fp, bp] = await Promise.all([
      FacultyProfile.findById(mentorRecord.facultyId)
        .select("institution department designation expertise mentorshipAreas")
        .lean(),
      Profile.findOne({
        $or: [
          { roleProfile: mentorRecord.facultyId, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
          { faculty_profile: mentorRecord.facultyId },
        ],
      })
        .select("user profilePhoto bio")
        .populate("user", "fullname username email")
        .lean(),
    ]);
    if (fp) {
      mentor = {
        ...fp,
        mentorshipStatus: mentorRecord.status,
        profilePhoto: bp?.profilePhoto ?? null,
        bio: bp?.bio ?? null,
        user: bp?.user ?? null,
      };
    }
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        project,
        mentor,
        proposals,
        progressUpdates,
        prototypes,
        testReports,
        finalReports,
      },
      "Project details fetched successfully"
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
    Prototype.aggregate([{ $match: { isRemoved: { $ne: true } } }, { $group: { _id: "$reviewStatus", count: { $sum: 1 } } }]),
    Prototype.countDocuments({ isRemoved: { $ne: true }, isFlagged: true }),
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

  const [
    problemsTrend,
    projectsTrend,
    usersTrend,
    completedProjectsTrend,
    problemUrgency,
    problemLocations,
    projectCategoryAgg,
    facultyProfiles,
    activeCountMap,
    mentorshipReqStatus,
    legacyPendingCount,
    adoptedProblemsCount,
    approvedPrototypesCount,
    approvedTestsCount,
    approvedFinalsCount,
  ] = await Promise.all([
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
    Problem.aggregate([
      { $match: { isDeleted: false } },
      { $group: { _id: "$urgency", count: { $sum: 1 } } },
    ]),
    Problem.aggregate([
      { $match: { isDeleted: false } },
      { $group: { _id: "$locationType", count: { $sum: 1 } } },
    ]),
    Project.aggregate([
      {
        $lookup: {
          from: "problems",
          localField: "problem",
          foreignField: "_id",
          as: "prob",
        },
      },
      { $unwind: { path: "$prob", preserveNullAndEmptyArrays: true } },
      { $group: { _id: { $ifNull: ["$prob.category", "uncategorized"] }, count: { $sum: 1 } } },
    ]),
    FacultyProfile.find({ verificationStatus: { $ne: "rejected" } }).select("_id maxTeams").lean(),
    getActiveTeamCountMapForFaculties([]),
    MentorshipRequest.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    FacultyProfile.countDocuments({ isRequested: true, isRequestAccepted: { $ne: true } }),
    Problem.countDocuments({ isDeleted: false, isAdopted: true }),
    Prototype.countDocuments({ isRemoved: { $ne: true }, reviewStatus: "approved" }),
    TestReport.countDocuments({ isDeleted: { $ne: true }, reviewStatus: "approved" }),
    FinalReport.countDocuments({ isDeleted: { $ne: true }, reviewStatus: "approved" }),
  ]);

  let totalActiveMentorships = 0;
  for (const teamSet of activeCountMap.values()) {
    totalActiveMentorships += teamSet.size;
  }

  const reqStatusMap = toCountMap(mentorshipReqStatus);
  const pendingMentorshipRequests = (reqStatusMap.pending || 0) + legacyPendingCount;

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
        breakdowns: {
          problemsByUrgency: toCountMap(problemUrgency),
          problemsByLocationType: toCountMap(problemLocations),
          projectsByCategory: toCountMap(projectCategoryAgg),
        },
        mentorship: {
          totalMentors: facultyProfiles.length,
          activeMentorships: totalActiveMentorships,
          pendingRequests: pendingMentorshipRequests,
          acceptedRequests: Math.max(reqStatusMap.accepted || 0, totalActiveMentorships),
          rejectedRequests: reqStatusMap.rejected || 0,
          avgTeamsPerMentor: facultyProfiles.length
            ? Math.round((totalActiveMentorships / facultyProfiles.length) * 100) / 100
            : 0,
        },
        impact: {
          problemsAddressed: adoptedProblemsCount,
          approvedPrototypes: approvedPrototypesCount,
          approvedTestReports: approvedTestsCount,
          approvedFinalReports: approvedFinalsCount,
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

const getAIUsageSummary = asyncHandler(async (req, res) => {
  const days = req.query.days;
  const stats = await getAIUsageStats({ days });
  return res
    .status(200)
    .json(new ApiResponse(200, stats, "AI usage statistics fetched successfully"));
});

const listDuplicateRelationships = asyncHandler(async (req, res) => {
  const status = req.query.status ? String(req.query.status) : "pending_review";
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);

  const filter = { relationshipType: "potential_duplicate" };
  if (status !== "all") {
    filter.duplicateStatus = status;
  }

  const [items, total] = await Promise.all([
    ProblemRelationship.find(filter)
      .populate("sourceProblem", "title category verificationStatus createdAt reportedBy")
      .populate("targetProblem", "title category verificationStatus createdAt reportedBy")
      .populate("reviewedBy", "fullname username")
      .sort({ similarityScore: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ProblemRelationship.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        duplicates: items,
        pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
      },
      "Duplicate relationships fetched successfully"
    )
  );
});

const reviewDuplicateRelationship = asyncHandler(async (req, res) => {
  const { relationshipId } = req.params;
  if (!mongoose.isValidObjectId(relationshipId)) {
    throw new ApiError(400, "Invalid relationship id");
  }
  const { duplicateStatus, reviewNote } = req.body ?? {};
  if (!["confirmed_duplicate", "dismissed"].includes(duplicateStatus)) {
    throw new ApiError(400, "duplicateStatus must be 'confirmed_duplicate' or 'dismissed'");
  }

  const updated = await ProblemRelationship.findByIdAndUpdate(
    relationshipId,
    {
      $set: {
        duplicateStatus,
        reviewedBy: req.user._id,
        reviewedAt: new Date(),
        ...(reviewNote ? { reviewNote: String(reviewNote).trim().slice(0, 500) } : {}),
      },
    },
    { new: true }
  )
    .populate("sourceProblem", "title category verificationStatus")
    .populate("targetProblem", "title category verificationStatus");

  if (!updated) {
    throw new ApiError(404, "Duplicate relationship not found");
  }

  await recordAuditLog({
    actorId: req.user._id,
    action: "problem_duplicate_reviewed",
    targetModel: "ProblemRelationship",
    targetId: updated._id,
    summary: `Duplicate candidate marked as ${duplicateStatus}`,
    metadata: { duplicateStatus, similarityScore: updated.similarityScore },
    req,
  }).catch(() => {});

  return res
    .status(200)
    .json(new ApiResponse(200, updated, "Duplicate review saved successfully"));
});

const triggerEmbeddingBackfill = asyncHandler(async (req, res) => {
  const batchSize = req.body?.batchSize ?? req.query.batchSize ?? 10;
  const force = Boolean(req.body?.force);
  const summary = await backfillProblemEmbeddings({
    batchSize,
    force,
    actorId: req.user._id,
  });
  return res
    .status(200)
    .json(new ApiResponse(200, summary, "Embedding backfill batch completed"));
});

const getDiscoveryStats = asyncHandler(async (req, res) => {
  const [
    totalActiveProblems,
    readyEmbeddings,
    failedEmbeddings,
    pendingDuplicates,
    confirmedDuplicates,
    dismissedDuplicates,
    relatedLinks,
    aiStats,
  ] = await Promise.all([
    Problem.countDocuments({ isDeleted: false }),
    ProblemEmbedding.countDocuments({ status: "ready" }),
    ProblemEmbedding.countDocuments({ status: "failed" }),
    ProblemRelationship.countDocuments({
      relationshipType: "potential_duplicate",
      duplicateStatus: "pending_review",
    }),
    ProblemRelationship.countDocuments({
      relationshipType: "potential_duplicate",
      duplicateStatus: "confirmed_duplicate",
    }),
    ProblemRelationship.countDocuments({
      relationshipType: "potential_duplicate",
      duplicateStatus: "dismissed",
    }),
    ProblemRelationship.countDocuments({
      relationshipType: { $in: ["closely_related", "cross_domain"] },
    }),
    getAIUsageStats({ days: req.query.days || 7 }),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        embeddings: {
          totalActiveProblems,
          readyEmbeddings,
          failedEmbeddings,
          coveragePercent:
            totalActiveProblems > 0
              ? Number(((readyEmbeddings / totalActiveProblems) * 100).toFixed(1))
              : 0,
        },
        duplicates: {
          pendingReview: pendingDuplicates,
          confirmed: confirmedDuplicates,
          dismissed: dismissedDuplicates,
        },
        relatedLinks,
        aiUsage: aiStats,
      },
      "Semantic discovery statistics fetched successfully"
    )
  );
});

const evaluateRecommendations = asyncHandler(async (req, res) => {
  const { dataset, kValues, experiment } = req.body ?? {};
  if (!Array.isArray(dataset) || dataset.length === 0) {
    throw new ApiError(400, "dataset must be a non-empty array of annotated samples");
  }
  const report = await runRecommendationEvaluation({
    dataset,
    kValues: Array.isArray(kValues) && kValues.length ? kValues : [5, 10],
    experiment: experiment || "default",
  });
  return res
    .status(200)
    .json(new ApiResponse(200, report, "Recommendation evaluation completed"));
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
  getProjectDetails,
  adminUpdateProjectStatus,
  listAllProposals,
  getDashboardStats,
  getPlatformAnalytics,
  getAuditLogs,
  getActivityHistory,
  getAIUsageSummary,
  listDuplicateRelationships,
  reviewDuplicateRelationship,
  triggerEmbeddingBackfill,
  getDiscoveryStats,
  evaluateRecommendations,
};
