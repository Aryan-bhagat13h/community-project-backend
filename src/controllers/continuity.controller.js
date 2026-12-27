import mongoose from "mongoose";
import {
  CONTINUATION_REQUEST_STATUSES,
  CONTINUITY_STATUSES,
  CONTINUITY_TYPES,
  HANDOVER_REVIEW_STATUSES,
} from "../config/continuity.config.js";
import { ContinuationRequest } from "../models/continuation-request.models.js";
import { Project } from "../models/project.models.js";
import { ProjectContinuity } from "../models/project-continuity.models.js";
import { ProjectHandover } from "../models/project-handover.models.js";
import { ProjectSnapshot } from "../models/project-snapshot.models.js";
import { StudentProfile } from "../models/student-profile.models.js";
import { Team } from "../models/team-models.js";
import { Profile } from "../models/profile.models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import { generateAIHandoverSummary } from "../utils/continuity-ai.service.js";
import {
  buildHandoverDraftData,
  compareSnapshots,
  computeHandoverReadiness,
  createContinuationProjectFromRequest,
  createProjectSnapshotDoc,
  getProjectLineage,
  scoreContinuationMatch,
} from "../utils/continuity.service.js";
import { getTeamRecipientIds, notifyUsers } from "../utils/notification.service.js";
import { updateProjectLifecycle } from "../utils/project-lifecycle.js";

function isValidId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

function cleanStringList(v, max = 20) {
  if (!Array.isArray(v)) {
    if (typeof v === "string" && v.trim()) {
      return v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, max);
    }
    return [];
  }
  return [...new Set(v.map((s) => String(s || "").trim()).filter(Boolean))].slice(0, max);
}

async function isProjectOwnerOrMember(user, project) {
  if (!user || !project) return false;
  if (user.role === "admin" || user.role === "faculty") return true;
  if (String(project.createdBy) === String(user._id)) return true;
  if (!project.team) return false;
  const team = await Team.findById(project.team).select("leader teamMembers").lean();
  if (!team) return false;
  return (
    String(team.leader) === String(user._id) ||
    (team.teamMembers || []).some((m) => String(m) === String(user._id))
  );
}

async function assertTeamMembership(user, teamId) {
  const team = await Team.findById(teamId).select("leader teamMembers name").lean();
  if (!team) throw new ApiError(404, "Team not found");
  const isMember =
    user.role === "admin" ||
    String(team.leader) === String(user._id) ||
    (team.teamMembers || []).some((m) => String(m) === String(user._id));
  if (!isMember) {
    throw new ApiError(403, "You must be a member of the requesting team.");
  }
  return team;
}

// POST /api/v1/continuity/projects/:projectId
export const createOrUpdateContinuity = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const project = await Project.findById(projectId).populate("team", "leader teamMembers").lean();
  if (!project) throw new ApiError(404, "Project not found");

  const allowed = await isProjectOwnerOrMember(req.user, project);
  if (!allowed) throw new ApiError(403, "Not authorized to manage continuity for this project");

  const {
    continuityType,
    visibility,
    availableForContinuation,
    continuationRequirements,
    preferredSkills,
    resourceRequirements,
    continuationReason,
    continuationDeadline,
    academicYear,
  } = req.body || {};

  if (continuityType && !CONTINUITY_TYPES.includes(continuityType)) {
    throw new ApiError(400, "Invalid continuityType");
  }
  if (visibility && !["private", "institution", "public"].includes(visibility)) {
    throw new ApiError(400, "Invalid visibility level");
  }

  let continuity = await ProjectContinuity.findOne({ sourceProject: project._id }).sort({
    version: -1,
  });

  const authors = [
    project.createdBy,
    project.team?.leader,
    ...(project.team?.teamMembers || []),
  ]
    .filter(Boolean)
    .map(String);

  if (!continuity) {
    continuity = await ProjectContinuity.create({
      sourceProject: project._id,
      sourceProblem: project.problem,
      sourceTeam: project.team?._id || project.team,
      originalAuthors: [...new Set(authors)],
      academicYear: academicYear || project.academicYear || undefined,
      continuityType: continuityType || "unfinished_project",
      visibility: visibility || "institution",
      availableForContinuation: Boolean(availableForContinuation),
      continuationRequirements: cleanStringList(continuationRequirements),
      preferredSkills: cleanStringList(preferredSkills),
      resourceRequirements: cleanStringList(resourceRequirements),
      continuationReason: continuationReason || undefined,
      continuationDeadline: continuationDeadline ? new Date(continuationDeadline) : undefined,
      continuityStatus: "preparing_handover",
      createdBy: req.user._id,
      version: 1,
    });
  } else {
    if (continuityType) continuity.continuityType = continuityType;
    if (visibility) continuity.visibility = visibility;
    if (typeof availableForContinuation === "boolean") {
      // Only allow making publicly available if handover is approved or caller is faculty/admin
      if (availableForContinuation && req.user.role === "student" && continuity.continuityStatus !== "available_for_continuation") {
        throw new ApiError(
          403,
          "A faculty or admin must approve the handover package before listing this project for continuation."
        );
      }
      continuity.availableForContinuation = availableForContinuation;
    }
    if (continuationRequirements !== undefined) {
      continuity.continuationRequirements = cleanStringList(continuationRequirements);
    }
    if (preferredSkills !== undefined) {
      continuity.preferredSkills = cleanStringList(preferredSkills);
    }
    if (resourceRequirements !== undefined) {
      continuity.resourceRequirements = cleanStringList(resourceRequirements);
    }
    if (continuationReason !== undefined) continuity.continuationReason = continuationReason;
    if (continuationDeadline !== undefined) {
      continuity.continuationDeadline = continuationDeadline
        ? new Date(continuationDeadline)
        : undefined;
    }
    if (academicYear !== undefined) continuity.academicYear = academicYear;
    await continuity.save();
  }

  return res
    .status(200)
    .json(new ApiResponse(200, continuity, "Project continuity record saved"));
});

// GET /api/v1/continuity/projects
export const listContinuationProjects = asyncHandler(async (req, res) => {
  const {
    continuityType,
    continuityStatus,
    skill,
    search,
    academicYear,
    page = 1,
    limit = 12,
  } = req.query;

  const filter = {};
  if (req.user.role === "student") {
    filter.availableForContinuation = true;
    filter.visibility = { $in: ["institution", "public"] };
  } else {
    if (continuityStatus && CONTINUITY_STATUSES.includes(continuityStatus)) {
      filter.continuityStatus = continuityStatus;
    }
  }
  if (continuityType && CONTINUITY_TYPES.includes(continuityType)) {
    filter.continuityType = continuityType;
  }
  if (academicYear) {
    filter.academicYear = String(academicYear).trim();
  }
  if (skill) {
    filter.preferredSkills = { $regex: String(skill).trim(), $options: "i" };
  }

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.min(50, Math.max(1, Number(limit) || 12));

  let query = ProjectContinuity.find(filter)
    .populate("sourceProject", "projectName projectDescription status technologies academicYear lineageDepth")
    .populate("sourceProblem", "title category")
    .populate("sourceTeam", "name")
    .populate("handoverPackage", "version readiness reviewStatus")
    .sort({ readinessScore: -1, updatedAt: -1 });

  const allMatching = await query.lean();

  const filtered = search
    ? allMatching.filter((c) => {
        const needle = String(search).toLowerCase();
        return (
          String(c.sourceProject?.projectName || "").toLowerCase().includes(needle) ||
          String(c.sourceProblem?.title || "").toLowerCase().includes(needle) ||
          (c.preferredSkills || []).some((s) => s.toLowerCase().includes(needle))
        );
      })
    : allMatching;

  const total = filtered.length;
  const items = filtered.slice((pageNum - 1) * limitNum, pageNum * limitNum);

  return res.status(200).json(
    new ApiResponse(
      200,
      { items, total, page: pageNum, limit: limitNum },
      "Continuation projects fetched"
    )
  );
});

// GET /api/v1/continuity/projects/:id
export const getContinuityDetails = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) throw new ApiError(400, "Invalid ID");

  // Accept either ProjectContinuity _id or sourceProject _id
  let continuity = await ProjectContinuity.findById(id)
    .populate("sourceProject", "projectName projectDescription objective expectedSolution status technologies academicYear lineageDepth rootProject parentProject team createdBy")
    .populate("sourceProblem", "title description category")
    .populate("sourceTeam", "name leader teamMembers")
    .populate("handoverPackage")
    .populate("activeContinuation", "projectName status lineageDepth")
    .lean();

  if (!continuity) {
    continuity = await ProjectContinuity.findOne({ sourceProject: id })
      .sort({ version: -1 })
      .populate("sourceProject", "projectName projectDescription objective expectedSolution status technologies academicYear lineageDepth rootProject parentProject team createdBy")
      .populate("sourceProblem", "title description category")
      .populate("sourceTeam", "name leader teamMembers")
      .populate("handoverPackage")
      .populate("activeContinuation", "projectName status lineageDepth")
      .lean();
  }

  if (!continuity) throw new ApiError(404, "Continuity record not found");

  const isOwner = await isProjectOwnerOrMember(req.user, continuity.sourceProject);
  if (
    req.user.role === "student" &&
    !isOwner &&
    !(continuity.availableForContinuation && continuity.visibility !== "private")
  ) {
    throw new ApiError(403, "This project continuity record is private.");
  }

  const requests =
    isOwner || req.user.role === "faculty" || req.user.role === "admin"
      ? await ContinuationRequest.find({ continuity: continuity._id })
          .populate("requestingTeam", "name")
          .populate("requestedBy", "username email")
          .sort({ createdAt: -1 })
          .lean()
      : await ContinuationRequest.find({
          continuity: continuity._id,
          requestedBy: req.user._id,
        })
          .populate("requestingTeam", "name")
          .sort({ createdAt: -1 })
          .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, { continuity, requests }, "Continuity details fetched"));
});

// POST /api/v1/continuity/projects/:projectId/handover
export const createHandoverDraft = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const project = await Project.findById(projectId).lean();
  if (!project) throw new ApiError(404, "Project not found");

  const allowed = await isProjectOwnerOrMember(req.user, project);
  if (!allowed) throw new ApiError(403, "Not authorized to create handover for this project");

  let continuity = await ProjectContinuity.findOne({ sourceProject: project._id }).sort({
    version: -1,
  });
  if (!continuity) {
    continuity = await ProjectContinuity.create({
      sourceProject: project._id,
      sourceProblem: project.problem,
      sourceTeam: project.team,
      originalAuthors: [project.createdBy],
      academicYear: project.academicYear || undefined,
      continuityStatus: "preparing_handover",
      createdBy: req.user._id,
      version: 1,
    });
  }

  const latestHandover = await ProjectHandover.findOne({ project: project._id })
    .sort({ version: -1 })
    .select("version")
    .lean();

  const draftData = await buildHandoverDraftData(project._id, {
    continuityId: continuity._id,
    actorId: req.user._id,
  });

  const nextVersion = (latestHandover?.version || 0) + 1;
  const handover = await ProjectHandover.create({
    ...draftData,
    version: nextVersion,
    versionHistory: [
      {
        version: nextVersion,
        changedBy: req.user._id,
        changedAt: new Date(),
        note: "Auto-extracted draft handover from existing project records",
      },
    ],
  });

  continuity.handoverPackage = handover._id;
  continuity.readinessScore = handover.readiness?.overallScore || 0;
  await continuity.save();

  return res
    .status(201)
    .json(new ApiResponse(201, handover, "Handover draft generated from project records"));
});

// PATCH /api/v1/continuity/handover/:id
export const updateHandoverDraft = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) throw new ApiError(400, "Invalid handover ID");

  const handover = await ProjectHandover.findById(id);
  if (!handover) throw new ApiError(404, "Handover package not found");

  const project = await Project.findById(handover.project).lean();
  const allowed = await isProjectOwnerOrMember(req.user, project);
  if (!allowed) throw new ApiError(403, "Not authorized to update this handover");

  if (handover.reviewStatus === "approved" && req.user.role === "student") {
    throw new ApiError(400, "Approved handover packages cannot be edited by students. Create a new version.");
  }

  const body = req.body || {};
  const scalarFields = [
    "architectureSummary",
    "installationInstructions",
    "envConfigNotes",
    "mentorFeedback",
    "visibility",
  ];
  for (const field of scalarFields) {
    if (body[field] !== undefined) handover[field] = body[field];
  }

  const listFields = [
    "objectives",
    "technologyStack",
    "repositoryReferences",
    "documentationReferences",
    "deploymentReferences",
    "completedModules",
    "incompleteModules",
    "knownIssues",
    "resourceRequirements",
    "recommendedNextSteps",
  ];
  for (const field of listFields) {
    if (body[field] !== undefined) handover[field] = cleanStringList(body[field], 30);
  }

  if (Array.isArray(body.pendingTasks)) {
    handover.pendingTasks = body.pendingTasks
      .filter((t) => t && t.title)
      .slice(0, 50)
      .map((t) => ({
        title: String(t.title).trim().slice(0, 180),
        description: t.description ? String(t.description).trim().slice(0, 800) : undefined,
        sourceReference: t.sourceReference ? String(t.sourceReference).trim() : "manual",
        priority: ["low", "medium", "high", "critical"].includes(t.priority) ? t.priority : "medium",
        requiredSkills: cleanStringList(t.requiredSkills, 10),
        dependencies: cleanStringList(t.dependencies, 10),
        acceptanceCriteria: t.acceptanceCriteria ? String(t.acceptanceCriteria).trim().slice(0, 400) : undefined,
        status: ["suggested", "pending", "in_progress", "completed", "rejected"].includes(t.status)
          ? t.status
          : "pending",
        aiSuggested: Boolean(t.aiSuggested),
      }));
  }

  if (body.projectOverview && typeof body.projectOverview === "object") {
    handover.projectOverview = {
      ...(handover.projectOverview || {}),
      ...body.projectOverview,
    };
  }

  handover.readiness = computeHandoverReadiness(handover.toObject());
  handover.versionHistory.push({
    version: handover.version,
    changedBy: req.user._id,
    changedAt: new Date(),
    note: "Handover draft updated",
  });
  await handover.save();

  if (handover.continuity) {
    await ProjectContinuity.findByIdAndUpdate(handover.continuity, {
      readinessScore: handover.readiness.overallScore,
    });
  }

  return res.status(200).json(new ApiResponse(200, handover, "Handover package updated"));
});

// POST /api/v1/continuity/handover/:id/generate
export const generateHandoverAI = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) throw new ApiError(400, "Invalid handover ID");

  const handover = await ProjectHandover.findById(id);
  if (!handover) throw new ApiError(404, "Handover package not found");

  const project = await Project.findById(handover.project).lean();
  const allowed = await isProjectOwnerOrMember(req.user, project);
  if (!allowed) throw new ApiError(403, "Not authorized to run AI summary on this handover");

  const aiResult = await generateAIHandoverSummary(handover.toObject(), {
    userId: req.user._id,
  });
  if (!aiResult.ok) {
    return res.status(200).json(
      new ApiResponse(
        200,
        { ok: false, reason: aiResult.reason, message: aiResult.message, handover },
        aiResult.message || "AI summary unavailable; manual handover editing remains active"
      )
    );
  }

  handover.aiDraftSummary = aiResult.summary;
  await handover.save();

  return res.status(200).json(
    new ApiResponse(
      200,
      { ok: true, cached: aiResult.cached, summary: aiResult.summary, handover },
      "AI handover draft summary generated (requires human confirmation)"
    )
  );
});

// POST /api/v1/continuity/handover/:id/submit
export const submitHandover = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) throw new ApiError(400, "Invalid handover ID");

  const handover = await ProjectHandover.findById(id);
  if (!handover) throw new ApiError(404, "Handover package not found");

  const project = await Project.findById(handover.project).lean();
  const allowed = await isProjectOwnerOrMember(req.user, project);
  if (!allowed) throw new ApiError(403, "Not authorized to submit this handover");

  handover.readiness = computeHandoverReadiness(handover.toObject());
  handover.reviewStatus = "submitted";
  handover.snapshotTimestamp = new Date();
  await handover.save();

  if (handover.continuity) {
    await ProjectContinuity.findByIdAndUpdate(handover.continuity, {
      continuityStatus: "awaiting_review",
      handoverPackage: handover._id,
      readinessScore: handover.readiness.overallScore,
    });
  }

  await createProjectSnapshotDoc(handover.project, {
    reason: "handover_submitted",
    actorId: req.user._id,
  }).catch(() => {});

  return res
    .status(200)
    .json(new ApiResponse(200, handover, "Handover package submitted for faculty review"));
});

// PATCH /api/v1/continuity/handover/:id/review
export const reviewHandover = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) throw new ApiError(400, "Invalid handover ID");

  const { decision, reviewComments, availableForContinuation } = req.body || {};
  if (!["approved", "changes_requested", "rejected"].includes(decision)) {
    throw new ApiError(400, "decision must be one of: approved, changes_requested, rejected");
  }
  if (!HANDOVER_REVIEW_STATUSES.includes(decision)) {
    throw new ApiError(400, "Invalid review status");
  }

  const handover = await ProjectHandover.findById(id);
  if (!handover) throw new ApiError(404, "Handover package not found");

  handover.reviewStatus = decision;
  handover.reviewedBy = req.user._id;
  handover.reviewedAt = new Date();
  handover.reviewComments = reviewComments ? String(reviewComments).trim().slice(0, 1000) : undefined;
  handover.readiness = computeHandoverReadiness(handover.toObject());
  await handover.save();

  const continuity = handover.continuity
    ? await ProjectContinuity.findById(handover.continuity)
    : null;

  if (continuity) {
    continuity.readinessScore = handover.readiness.overallScore;
    if (decision === "approved") {
      continuity.continuityStatus = "available_for_continuation";
      continuity.availableForContinuation =
        typeof availableForContinuation === "boolean" ? availableForContinuation : true;
      continuity.approvedBy = req.user._id;
      continuity.approvedAt = new Date();
    } else if (decision === "changes_requested") {
      continuity.continuityStatus = "preparing_handover";
      continuity.availableForContinuation = false;
    } else {
      continuity.continuityStatus = "not_available";
      continuity.availableForContinuation = false;
    }
    await continuity.save();

    const teamRecipients = await getTeamRecipientIds(continuity.sourceTeam);
    if (teamRecipients.length > 0) {
      await notifyUsers({
        recipientIds: teamRecipients,
        type: "general",
        title: `Handover package ${decision.replace("_", " ")}`,
        message: reviewComments || `Your handover package v${handover.version} was ${decision.replace("_", " ")}.`,
        link: `/student/projects/${continuity.sourceProject}`,
      }).catch(() => {});
    }
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { handover, continuity }, `Handover ${decision}`));
});

// POST /api/v1/continuity/projects/:projectId/abandon
export const abandonProjectForContinuity = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const project = await Project.findById(projectId).populate("team", "leader teamMembers").lean();
  if (!project) throw new ApiError(404, "Project not found");

  const allowed = await isProjectOwnerOrMember(req.user, project);
  if (!allowed) {
    throw new ApiError(403, "Only project team members, faculty, or admins can abandon this project for continuity.");
  }
  if (project.status === "completed") {
    throw new ApiError(400, "Completed projects cannot be abandoned; use continuity extension instead.");
  }

  const reason = req.body?.reason
    ? String(req.body.reason).trim().slice(0, 1000)
    : "Project abandoned and opened for handover/continuation.";
  const targetStatus = req.body?.markCancelled ? "cancelled" : "on_hold";

  const updatedProject = await updateProjectLifecycle(
    project._id,
    targetStatus,
    req.user._id,
    reason,
    { force: true }
  );

  let continuity = await ProjectContinuity.findOne({ sourceProject: project._id }).sort({
    version: -1,
  });
  const authors = [
    project.createdBy,
    project.team?.leader,
    ...(project.team?.teamMembers || []),
  ]
    .filter(Boolean)
    .map(String);

  if (!continuity) {
    continuity = await ProjectContinuity.create({
      sourceProject: project._id,
      sourceProblem: project.problem,
      sourceTeam: project.team?._id || project.team,
      originalAuthors: [...new Set(authors)],
      academicYear: project.academicYear || undefined,
      continuityType: "unfinished_project",
      visibility: req.body?.visibility === "public" ? "public" : "institution",
      continuationReason: reason,
      continuityStatus: "preparing_handover",
      createdBy: req.user._id,
      version: 1,
    });
  } else {
    continuity.continuityStatus = "preparing_handover";
    continuity.continuationReason = reason;
    await continuity.save();
  }

  let handover = null;
  if (!continuity.handoverPackage) {
    const draftData = await buildHandoverDraftData(project._id, {
      continuityId: continuity._id,
      actorId: req.user._id,
    });
    handover = await ProjectHandover.create({
      ...draftData,
      version: 1,
      versionHistory: [
        {
          version: 1,
          changedBy: req.user._id,
          changedAt: new Date(),
          note: "Auto-extracted draft handover created when project was abandoned for continuity",
        },
      ],
    });
    continuity.handoverPackage = handover._id;
    continuity.readinessScore = handover.readiness?.overallScore || 0;
    await continuity.save();
  }

  await createProjectSnapshotDoc(project._id, {
    reason: "project_abandoned_for_continuity",
    actorId: req.user._id,
  }).catch(() => {});

  return res.status(200).json(
    new ApiResponse(
      200,
      { project: updatedProject, continuity, handover },
      `Project marked as "${targetStatus}" and prepared for handover & continuation.`
    )
  );
});

// POST /api/v1/continuity/:id/requests
export const submitContinuationRequest = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) throw new ApiError(400, "Invalid continuity ID");

  const continuity = await ProjectContinuity.findById(id);
  if (!continuity) throw new ApiError(404, "Continuity listing not found");
  if (!continuity.availableForContinuation) {
    throw new ApiError(400, "This project is not currently open for continuation requests.");
  }

  const {
    requestingTeam,
    proposedMentor,
    continuationProposal,
    plannedImprovements,
    proposedMethodology,
    requiredResources,
    expectedOutcomes,
    acknowledgedLimitations,
  } = req.body || {};

  if (!isValidId(requestingTeam)) throw new ApiError(400, "Valid requestingTeam ID is required");
  if (!continuationProposal || String(continuationProposal).trim().length < 20) {
    throw new ApiError(400, "continuationProposal must be at least 20 characters");
  }

  await assertTeamMembership(req.user, requestingTeam);

  if (String(requestingTeam) === String(continuity.sourceTeam)) {
    throw new ApiError(400, "The original source team already owns this project.");
  }

  const existing = await ContinuationRequest.findOne({
    continuity: continuity._id,
    requestingTeam,
    requestStatus: { $in: ["draft", "submitted", "under_review", "changes_requested", "approved"] },
  }).lean();
  if (existing) {
    throw new ApiError(409, "Your team already has an active continuation request for this project.");
  }

  const requestDoc = await ContinuationRequest.create({
    sourceProject: continuity.sourceProject,
    continuity: continuity._id,
    requestingTeam,
    requestedBy: req.user._id,
    proposedMentor: proposedMentor && isValidId(proposedMentor) ? proposedMentor : undefined,
    continuationProposal: String(continuationProposal).trim().slice(0, 2500),
    plannedImprovements: cleanStringList(plannedImprovements),
    proposedMethodology: proposedMethodology ? String(proposedMethodology).trim().slice(0, 2000) : undefined,
    requiredResources: cleanStringList(requiredResources),
    expectedOutcomes: expectedOutcomes ? String(expectedOutcomes).trim().slice(0, 1500) : undefined,
    acknowledgedLimitations: Boolean(acknowledgedLimitations),
    requestStatus: "submitted",
  });

  continuity.continuityStatus = "continuation_requested";
  await continuity.save();

  const sourceRecipients = await getTeamRecipientIds(continuity.sourceTeam);
  if (sourceRecipients.length > 0) {
    await notifyUsers({
      recipientIds: sourceRecipients,
      type: "general",
      title: "New continuation request received",
      message: "A team has requested to continue your project.",
      link: `/student/projects/${continuity.sourceProject}`,
    }).catch(() => {});
  }

  return res
    .status(201)
    .json(new ApiResponse(201, requestDoc, "Continuation request submitted"));
});

// PATCH /api/v1/continuity/requests/:id/review
export const reviewContinuationRequest = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) throw new ApiError(400, "Invalid request ID");

  const { decision, reviewComments } = req.body || {};
  if (!["approved", "rejected", "changes_requested", "under_review"].includes(decision)) {
    throw new ApiError(400, "Invalid decision");
  }
  if (!CONTINUATION_REQUEST_STATUSES.includes(decision)) {
    throw new ApiError(400, "Invalid status");
  }

  const reqDoc = await ContinuationRequest.findById(id);
  if (!reqDoc) throw new ApiError(404, "Continuation request not found");

  const continuity = await ProjectContinuity.findById(reqDoc.continuity);
  if (!continuity) throw new ApiError(404, "Associated continuity record not found");

  const sourceProject = await Project.findById(reqDoc.sourceProject).lean();
  const isOwner = await isProjectOwnerOrMember(req.user, sourceProject);
  if (!isOwner && req.user.role !== "faculty" && req.user.role !== "admin") {
    throw new ApiError(403, "Only faculty, admins, or the original team can review continuation requests.");
  }

  reqDoc.requestStatus = decision;
  reqDoc.reviewer = req.user._id;
  reqDoc.reviewComments = reviewComments ? String(reviewComments).trim().slice(0, 1000) : undefined;
  reqDoc.reviewedAt = new Date();
  await reqDoc.save();

  let createdProject = null;
  if (decision === "approved") {
    createdProject = await createContinuationProjectFromRequest(
      reqDoc,
      continuity,
      req.user._id
    );
  } else if (decision === "rejected") {
    continuity.continuityStatus = "available_for_continuation";
    await continuity.save();
  }

  const reqTeamRecipients = await getTeamRecipientIds(reqDoc.requestingTeam);
  if (reqTeamRecipients.length > 0) {
    await notifyUsers({
      recipientIds: reqTeamRecipients,
      type: decision === "approved" ? "mentorship_accepted" : "general",
      title: `Continuation request ${decision.replace("_", " ")}`,
      message:
        decision === "approved" && createdProject
          ? `Your continuation request was approved. Project "${createdProject.projectName}" has been created.`
          : reviewComments || `Your continuation request is now ${decision.replace("_", " ")}.`,
      link: createdProject ? `/student/projects/${createdProject._id}` : "/student/continuity",
    }).catch(() => {});
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      { request: reqDoc, continuationProject: createdProject },
      decision === "approved"
        ? "Continuation request approved and child project initialized"
        : `Continuation request updated to ${decision}`
    )
  );
});

// GET /api/v1/continuity/projects/:projectId/lineage
export const getLineage = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const lineage = await getProjectLineage(projectId);
  if (!lineage) throw new ApiError(404, "Project not found");

  return res.status(200).json(new ApiResponse(200, lineage, "Project lineage fetched"));
});

// GET /api/v1/continuity/projects/:projectId/snapshots
export const listSnapshots = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const snapshots = await ProjectSnapshot.find({ project: projectId })
    .sort({ version: -1 })
    .lean();

  return res.status(200).json(new ApiResponse(200, snapshots, "Project snapshots fetched"));
});

// POST /api/v1/continuity/projects/:projectId/snapshots
export const createSnapshot = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const project = await Project.findById(projectId).lean();
  if (!project) throw new ApiError(404, "Project not found");

  const allowed = await isProjectOwnerOrMember(req.user, project);
  if (!allowed) throw new ApiError(403, "Not authorized to snapshot this project");

  const snapshot = await createProjectSnapshotDoc(project._id, {
    reason: req.body?.reason || "manual_snapshot",
    actorId: req.user._id,
  });

  return res.status(201).json(new ApiResponse(201, snapshot, "Immutable project snapshot created"));
});

// GET /api/v1/continuity/projects/:projectId/comparison
export const compareProjectGenerations = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const { fromVersion, toVersion } = req.query;
  const snapshots = await ProjectSnapshot.find({ project: projectId })
    .sort({ version: 1 })
    .lean();

  if (snapshots.length === 0) {
    return res
      .status(200)
      .json(new ApiResponse(200, { available: false, reason: "No snapshots exist yet." }, "No snapshots to compare"));
  }

  const prevSnap = fromVersion
    ? snapshots.find((s) => s.version === Number(fromVersion))
    : snapshots[0];
  const currSnap = toVersion
    ? snapshots.find((s) => s.version === Number(toVersion))
    : snapshots[snapshots.length - 1];

  if (!prevSnap || !currSnap) {
    throw new ApiError(404, "Requested snapshot version(s) not found");
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { available: true, comparison: compareSnapshots(prevSnap, currSnap) },
        "Snapshot comparison computed"
      )
    );
});

// GET /api/v1/continuity/projects/:projectId/remaining-work
export const getRemainingWork = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const handover = await ProjectHandover.findOne({ project: projectId })
    .sort({ version: -1 })
    .select("version pendingTasks incompleteModules recommendedNextSteps knownIssues readiness")
    .lean();

  if (!handover) {
    return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          { pendingTasks: [], incompleteModules: [], recommendedNextSteps: [], knownIssues: [] },
          "No handover backlog documented yet"
        )
      );
  }

  return res
    .status(200)
    .json(new ApiResponse(200, handover, "Remaining work backlog fetched"));
});

// GET /api/v1/continuity/recommendations
export const getContinuationRecommendations = asyncHandler(async (req, res) => {
  const profile = await Profile.findOne({ user: req.user._id }).select("roleProfile student_profile").lean();
  let studentSkills = [];
  if (profile?.roleProfile || profile?.student_profile) {
    const sp = await StudentProfile.findById(profile.roleProfile || profile.student_profile)
      .select("skills")
      .lean();
    if (Array.isArray(sp?.skills)) studentSkills = sp.skills;
  }

  const listings = await ProjectContinuity.find({
    availableForContinuation: true,
    visibility: { $in: ["institution", "public"] },
  })
    .populate("sourceProject", "projectName projectDescription status technologies academicYear")
    .populate("sourceProblem", "title category")
    .populate("sourceTeam", "name")
    .limit(30)
    .lean();

  const ranked = listings
    .map((c) => ({
      continuity: c,
      match: scoreContinuationMatch(studentSkills, c),
    }))
    .sort((a, b) => b.match.compatibilityScore - a.match.compatibilityScore)
    .slice(0, 10);

  return res
    .status(200)
    .json(new ApiResponse(200, ranked, "Continuation recommendations computed"));
});
