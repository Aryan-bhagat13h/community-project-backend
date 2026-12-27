import mongoose from "mongoose";
import {
  COMPLEXITY_LEVELS,
  computeRiskLevel,
  PROFICIENCY_LEVELS,
  RISK_CATEGORIES,
} from "../config/team-feasibility.config.js";
import { Problem } from "../models/problem.models.js";
import { ProblemRequirement } from "../models/problem-requirement.models.js";
import { Profile } from "../models/profile.models.js";
import { Project } from "../models/project.models.js";
import { ProjectFeasibilityAssessment } from "../models/project-feasibility.models.js";
import { ProjectRisk } from "../models/project-risk.models.js";
import { StudentProfile } from "../models/student-profile.models.js";
import { Team } from "../models/team-models.js";
import { TeamFormationProposal } from "../models/team-formation-proposal.models.js";
import { WorkspaceTask } from "../models/workspace-task.models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import { getTeamMentorUserId, notifyUsers } from "../utils/notification.service.js";
import { extractProblemRequirementsWithAI } from "../utils/team-feasibility-ai.service.js";
import {
  computeFeasibilityAssessment,
  computeTeamSkillCoverage,
  getMemberCapabilitiesForUsers,
  loadEligibleStudentCapabilities,
  scoreCandidateMatch,
} from "../utils/team-feasibility.service.js";
import { ensureWorkspaceForProject } from "../utils/workspace.service.js";

function isValidId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

function cleanStrList(v, max = 20) {
  if (!Array.isArray(v)) {
    if (typeof v === "string" && v.trim()) {
      return v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, max);
    }
    return [];
  }
  return [...new Set(v.map((s) => String(s || "").trim()).filter(Boolean))].slice(0, max);
}

function sanitizeSkills(raw = [], defaultSource = "manual") {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s) => s && (typeof s === "string" || s.name))
    .slice(0, 25)
    .map((s) => {
      if (typeof s === "string") {
        return { name: s.trim(), minLevel: "intermediate", importance: "important", source: defaultSource };
      }
      return {
        name: String(s.name).trim().slice(0, 100),
        minLevel: PROFICIENCY_LEVELS.includes(s.minLevel) ? s.minLevel : "intermediate",
        importance: ["critical", "important", "optional"].includes(s.importance) ? s.importance : "important",
        source: s.source || defaultSource,
      };
    });
}

// ==================== PROBLEM REQUIREMENTS ====================

// GET /api/v1/team-feasibility/problems/:problemId/requirements
export const getProblemRequirements = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!isValidId(problemId)) throw new ApiError(400, "Invalid problem ID");
  const doc = await ProblemRequirement.findOne({ problem: problemId }).lean();
  return res
    .status(200)
    .json(new ApiResponse(200, doc || null, doc ? "Requirements fetched" : "No requirements defined yet"));
});

// PUT /api/v1/team-feasibility/problems/:problemId/requirements
export const upsertProblemRequirements = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!isValidId(problemId)) throw new ApiError(400, "Invalid problem ID");
  const problem = await Problem.findById(problemId).select("_id reportedBy").lean();
  if (!problem) throw new ApiError(404, "Problem not found");

  const isPrivileged =
    req.user.role === "admin" ||
    req.user.role === "super_admin" ||
    req.user.role === "faculty" ||
    String(problem.reportedBy) === String(req.user._id);
  if (!isPrivileged) {
    throw new ApiError(403, "Only the reporter, faculty, or admin can edit problem requirements.");
  }

  const body = req.body || {};
  const existing = await ProblemRequirement.findOne({ problem: problemId });
  const payload = {
    problem: problemId,
    requiredSkills: sanitizeSkills(body.requiredSkills, req.user.role === "faculty" ? "faculty_reviewed" : "manual"),
    domainKnowledge: cleanStrList(body.domainKnowledge),
    researchCapabilities: cleanStrList(body.researchCapabilities),
    toolsAndTechnologies: cleanStrList(body.toolsAndTechnologies),
    requiredEquipment: cleanStrList(body.requiredEquipment),
    requiredDatasets: cleanStrList(body.requiredDatasets),
    interdisciplinaryFields: cleanStrList(body.interdisciplinaryFields),
    expectedDeliverables: cleanStrList(body.expectedDeliverables),
    externalDependencies: cleanStrList(body.externalDependencies),
    testingRequirements: cleanStrList(body.testingRequirements),
    complexity: COMPLEXITY_LEVELS.includes(body.complexity) ? body.complexity : "medium",
    estimatedDurationWeeks: body.estimatedDurationWeeks ? Number(body.estimatedDurationWeeks) : undefined,
    estimatedResourceNotes: body.estimatedResourceNotes ? String(body.estimatedResourceNotes).slice(0, 1500) : undefined,
    reviewStatus: req.user.role === "faculty" || req.user.role === "admin" ? "reviewed" : "draft",
    reviewedBy: req.user.role === "faculty" || req.user.role === "admin" ? req.user._id : undefined,
    reviewedAt: req.user.role === "faculty" || req.user.role === "admin" ? new Date() : undefined,
  };

  const doc = existing
    ? await ProblemRequirement.findOneAndUpdate(
        { problem: problemId },
        { $set: { ...payload, version: (existing.version || 1) + 1 } },
        { returnDocument: "after" }
      )
    : await ProblemRequirement.create({ ...payload, createdBy: req.user._id, version: 1 });

  return res.status(200).json(new ApiResponse(200, doc, "Problem requirements saved"));
});

// POST /api/v1/team-feasibility/problems/:problemId/requirements/extract
export const extractRequirementsAI = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!isValidId(problemId)) throw new ApiError(400, "Invalid problem ID");
  const problem = await Problem.findById(problemId).lean();
  if (!problem) throw new ApiError(404, "Problem not found");

  const aiRes = await extractProblemRequirementsWithAI(problem, { userId: req.user._id });
  if (!aiRes.ok) {
    return res.status(200).json(new ApiResponse(200, aiRes, aiRes.message || "AI extraction unavailable"));
  }

  const ext = aiRes.extracted;
  const doc = await ProblemRequirement.findOneAndUpdate(
    { problem: problemId },
    {
      $set: {
        problem: problemId,
        requiredSkills: sanitizeSkills(ext.requiredSkills, "ai_suggested"),
        domainKnowledge: cleanStrList(ext.domainKnowledge),
        toolsAndTechnologies: cleanStrList(ext.toolsAndTechnologies),
        requiredEquipment: cleanStrList(ext.requiredEquipment),
        requiredDatasets: cleanStrList(ext.requiredDatasets),
        expectedDeliverables: cleanStrList(ext.expectedDeliverables),
        externalDependencies: cleanStrList(ext.externalDependencies),
        complexity: COMPLEXITY_LEVELS.includes(ext.complexity) ? ext.complexity : "medium",
        estimatedDurationWeeks: ext.estimatedDurationWeeks ? Number(ext.estimatedDurationWeeks) : undefined,
        reviewStatus: "ai_suggested",
        sourceContentHash: aiRes.contentHash,
        aiExtractionMeta: {
          model: ext.model,
          extractedAt: ext.extractedAt,
          disclaimer: ext.disclaimer,
        },
      },
      $setOnInsert: { createdBy: req.user._id, version: 1 },
    },
    { upsert: true, returnDocument: "after" }
  );

  return res.status(200).json(
    new ApiResponse(
      200,
      { cached: aiRes.cached, requirements: doc },
      "AI-suggested requirements generated (pending human review)"
    )
  );
});

// ==================== STUDENT CAPABILITIES ====================

// PATCH /api/v1/team-feasibility/capabilities/me
export const updateMyCapabilities = asyncHandler(async (req, res) => {
  const profile = await Profile.findOne({ user: req.user._id });
  if (!profile || (!profile.roleProfile && !profile.student_profile)) {
    throw new ApiError(404, "Student profile not found. Create your student profile first.");
  }
  const sp = await StudentProfile.findById(profile.roleProfile || profile.student_profile);
  if (!sp) throw new ApiError(404, "Student profile not found");

  const body = req.body || {};
  if (Array.isArray(body.skills)) {
    sp.skills = body.skills
      .filter((s) => s && s.name)
      .slice(0, 25)
      .map((s) => ({
        name: String(s.name).trim().slice(0, 80),
        level: PROFICIENCY_LEVELS.includes(s.level) ? s.level : "intermediate",
        // Students cannot self-verify skills as faculty_verified
        verificationStatus: "self_reported",
      }));
  }
  if (body.researchInterests !== undefined) sp.researchInterests = cleanStrList(body.researchInterests);
  if (body.preferredDomains !== undefined) sp.preferredDomains = cleanStrList(body.preferredDomains);
  if (body.certifications !== undefined) sp.certifications = cleanStrList(body.certifications);
  if (body.preferredRoles !== undefined) sp.preferredRoles = cleanStrList(body.preferredRoles);
  if (body.researchExperience !== undefined) {
    sp.researchExperience = String(body.researchExperience).slice(0, 1500);
  }
  if (["available", "limited", "unavailable"].includes(body.availabilityStatus)) {
    sp.availabilityStatus = body.availabilityStatus;
  }
  if (body.weeklyHoursAvailable !== undefined) {
    sp.weeklyHoursAvailable = Math.max(0, Math.min(60, Number(body.weeklyHoursAvailable) || 0));
  }
  if (body.preferredTeamSize !== undefined) {
    sp.preferredTeamSize = Math.max(2, Math.min(8, Number(body.preferredTeamSize) || 4));
  }
  if (typeof body.openToTeamInvites === "boolean") {
    sp.openToTeamInvites = body.openToTeamInvites;
  }

  await sp.save();
  return res.status(200).json(new ApiResponse(200, sp, "Capability profile updated"));
});

// PATCH /api/v1/team-feasibility/capabilities/:studentUserId/verify-skill  (faculty/admin)
export const verifyStudentSkill = asyncHandler(async (req, res) => {
  const { studentUserId } = req.params;
  const { skillName, verificationStatus = "faculty_verified" } = req.body || {};
  if (!isValidId(studentUserId) || !skillName) {
    throw new ApiError(400, "Valid studentUserId and skillName are required");
  }
  const profile = await Profile.findOne({ user: studentUserId }).lean();
  if (!profile) throw new ApiError(404, "Student profile not found");
  const sp = await StudentProfile.findById(profile.roleProfile || profile.student_profile);
  if (!sp) throw new ApiError(404, "Student profile not found");

  const idx = sp.skills.findIndex(
    (s) => String(s.name).toLowerCase() === String(skillName).trim().toLowerCase()
  );
  if (idx === -1) throw new ApiError(404, "Skill not found on student profile");

  sp.skills[idx].verificationStatus = verificationStatus;
  sp.skills[idx].verifiedBy = req.user._id;
  sp.skills[idx].verifiedAt = new Date();
  await sp.save();

  await notifyUsers({
    recipientIds: [studentUserId],
    senderId: req.user._id,
    type: "general",
    title: "Skill Verified by Faculty",
    message: `Your skill "${skillName}" has been verified by ${req.user.fullname || "faculty"}.`,
    relatedModel: "StudentProfile",
    relatedId: sp._id,
  }).catch(() => {});

  return res.status(200).json(new ApiResponse(200, sp.skills[idx], "Skill verification updated"));
});

// ==================== TEAM FORMATION & MATCHING ====================

// GET /api/v1/team-feasibility/problems/:problemId/candidates
export const recommendCandidates = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!isValidId(problemId)) throw new ApiError(400, "Invalid problem ID");
  const { teamId, limit = 15 } = req.query;

  const [problem, requirements] = await Promise.all([
    Problem.findById(problemId).lean(),
    ProblemRequirement.findOne({ problem: problemId }).lean(),
  ]);
  if (!problem) throw new ApiError(404, "Problem not found");

  let excludeUserIds = [req.user._id];
  let existingCoverage = null;
  if (teamId && isValidId(teamId)) {
    const team = await Team.findById(teamId).select("leader teamMembers").lean();
    if (team) {
      const memberIds = [team.leader, ...(team.teamMembers || [])].filter(Boolean);
      excludeUserIds = [...new Set([...excludeUserIds.map(String), ...memberIds.map(String)])];
      const memberCaps = await getMemberCapabilitiesForUsers(memberIds);
      existingCoverage = computeTeamSkillCoverage(requirements?.requiredSkills || [], memberCaps);
    }
  }

  const candidates = await loadEligibleStudentCapabilities({ excludeUserIds });
  const ranked = candidates
    .map((candidate) =>
      scoreCandidateMatch({
        candidate,
        requirements,
        problem,
        existingTeamCoverage: existingCoverage,
      })
    )
    .sort((a, b) => b.matchScore - a.matchScore)
    .slice(0, Math.min(50, Math.max(1, Number(limit) || 15)));

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        problemId: String(problem._id),
        existingTeamCoverage: existingCoverage,
        candidates: ranked,
      },
      "Candidate recommendations computed deterministically"
    )
  );
});

// POST /api/v1/team-feasibility/teams/analyze-coverage
export const analyzeTeamCoverage = asyncHandler(async (req, res) => {
  const { problemId, teamId, memberUserIds } = req.body || {};
  if (!isValidId(problemId)) throw new ApiError(400, "Valid problemId is required");

  const requirements = await ProblemRequirement.findOne({ problem: problemId }).lean();
  let userIds = Array.isArray(memberUserIds) ? memberUserIds.filter(isValidId) : [];

  if (userIds.length === 0 && teamId && isValidId(teamId)) {
    const team = await Team.findById(teamId).select("leader teamMembers").lean();
    if (team) userIds = [...new Set([team.leader, ...(team.teamMembers || [])].filter(Boolean).map(String))];
  }

  const memberCaps = await getMemberCapabilitiesForUsers(userIds);
  const coverage = computeTeamSkillCoverage(requirements?.requiredSkills || [], memberCaps);

  return res.status(200).json(
    new ApiResponse(200, { memberCount: userIds.length, coverage }, "Team skill coverage analyzed")
  );
});

// POST /api/v1/team-feasibility/proposals  (save/preview proposed team composition)
export const createFormationProposal = asyncHandler(async (req, res) => {
  const { problemId, projectId, name, targetTeamSize, candidateUsers = [] } = req.body || {};
  if (!isValidId(problemId) || !name) {
    throw new ApiError(400, "Valid problemId and name are required");
  }
  const cleanUsers = [...new Set(candidateUsers.filter(isValidId))];
  const requirements = await ProblemRequirement.findOne({ problem: problemId }).lean();
  const memberCaps = await getMemberCapabilitiesForUsers(cleanUsers);
  const coverage = computeTeamSkillCoverage(requirements?.requiredSkills || [], memberCaps);

  const strengths = [];
  const weaknesses = [];
  if (coverage.weightedCoveragePercent !== null && coverage.weightedCoveragePercent >= 75) {
    strengths.push(`Covers ${coverage.weightedCoveragePercent}% of weighted required skills`);
  }
  if (coverage.criticalMissing?.length > 0) {
    weaknesses.push(`Missing critical skill(s): ${coverage.criticalMissing.join(", ")}`);
  }

  const proposal = await TeamFormationProposal.create({
    problem: problemId,
    project: projectId && isValidId(projectId) ? projectId : undefined,
    name: String(name).trim().slice(0, 120),
    targetTeamSize: Math.max(2, Math.min(8, Number(targetTeamSize) || 4)),
    candidateUsers: cleanUsers,
    coverageSummary: coverage,
    strengths,
    weaknesses,
    algorithmVersion: "tf-v1.0",
    status: "saved",
    createdBy: req.user._id,
  });

  return res.status(201).json(new ApiResponse(201, proposal, "Team composition proposal saved"));
});

// POST /api/v1/team-feasibility/proposals/compare
export const compareFormationProposals = asyncHandler(async (req, res) => {
  const { proposalIds = [] } = req.body || {};
  const validIds = proposalIds.filter(isValidId).slice(0, 5);
  if (validIds.length < 2) {
    throw new ApiError(400, "Provide at least 2 proposalIds to compare");
  }
  const proposals = await TeamFormationProposal.find({ _id: { $in: validIds } }).lean();
  return res.status(200).json(
    new ApiResponse(
      200,
      {
        proposals: proposals.map((p) => ({
          id: p._id,
          name: p.name,
          candidateCount: p.candidateUsers?.length || 0,
          coveragePercent: p.coverageSummary?.weightedCoveragePercent ?? null,
          criticalMissingCount: p.coverageSummary?.criticalMissing?.length || 0,
          strengths: p.strengths,
          weaknesses: p.weaknesses,
        })),
        note: "No single configuration is universally superior; choose based on project constraints and priorities.",
      },
      "Team compositions compared"
    )
  );
});

// ==================== FEASIBILITY ASSESSMENTS ====================

// POST /api/v1/team-feasibility/projects/:projectId/assess
export const assessProjectFeasibility = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");

  const project = await Project.findById(projectId).lean();
  if (!project) throw new ApiError(404, "Project not found");

  const requirements = project.problem
    ? await ProblemRequirement.findOne({ problem: project.problem }).lean()
    : null;
  const team = project.team
    ? await Team.findById(project.team).select("leader teamMembers").lean()
    : null;
  const memberIds = team
    ? [...new Set([team.leader, ...(team.teamMembers || [])].filter(Boolean).map(String))]
    : [String(project.createdBy)];
  const memberCapabilities = await getMemberCapabilitiesForUsers(memberIds);
  const mentorUserId = project.team ? await getTeamMentorUserId(project.team).catch(() => null) : null;

  const computed = await computeFeasibilityAssessment({
    project,
    requirements,
    memberCapabilities,
    financialInputs: req.body?.financialInputs || null,
    resourceAvailabilityConfirmed: Boolean(req.body?.resourceAvailabilityConfirmed),
    mentorAssigned: Boolean(mentorUserId),
  });

  const latest = await ProjectFeasibilityAssessment.findOne({ project: project._id })
    .sort({ version: -1 })
    .select("version")
    .lean();

  const doc = await ProjectFeasibilityAssessment.create({
    project: project._id,
    problem: project.problem,
    team: project.team,
    version: (latest?.version || 0) + 1,
    assessmentType: "system_generated",
    ...computed,
    financialInputs: req.body?.financialInputs || undefined,
    createdBy: req.user._id,
  });

  return res.status(201).json(new ApiResponse(201, doc, "Feasibility assessment computed"));
});

// GET /api/v1/team-feasibility/projects/:projectId/assessments
export const getProjectFeasibilityHistory = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");
  const list = await ProjectFeasibilityAssessment.find({ project: projectId })
    .populate("facultyReviews.reviewer", "fullname username role")
    .sort({ version: -1 })
    .lean();
  return res.status(200).json(new ApiResponse(200, list, "Feasibility history fetched"));
});

// POST /api/v1/team-feasibility/assessments/:id/review  (faculty/admin)
export const submitFacultyFeasibilityReview = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) throw new ApiError(400, "Invalid assessment ID");
  const assessment = await ProjectFeasibilityAssessment.findById(id);
  if (!assessment) throw new ApiError(404, "Assessment not found");

  const { decision, technicalObservations, recommendedScopeChanges, missingExpertise, suggestedResources } =
    req.body || {};

  // Append faculty review WITHOUT overwriting the original system-generated assessment
  assessment.facultyReviews.push({
    reviewer: req.user._id,
    decision: ["approved", "revision_requested", "noted"].includes(decision) ? decision : "noted",
    technicalObservations: technicalObservations ? String(technicalObservations).slice(0, 2000) : undefined,
    recommendedScopeChanges: recommendedScopeChanges ? String(recommendedScopeChanges).slice(0, 1500) : undefined,
    missingExpertise: cleanStrList(missingExpertise),
    suggestedResources: cleanStrList(suggestedResources),
    reviewedAt: new Date(),
  });
  await assessment.save();

  await notifyUsers({
    recipientIds: [assessment.createdBy],
    senderId: req.user._id,
    type: "general",
    title: "Faculty Feasibility Review Submitted",
    message: `${req.user.fullname || "Faculty"} reviewed your feasibility assessment v${assessment.version}.`,
    relatedModel: "Project",
    relatedId: assessment.project,
  }).catch(() => {});

  return res.status(200).json(new ApiResponse(200, assessment, "Faculty review recorded"));
});

// ==================== PROJECT RISKS ====================

// GET /api/v1/team-feasibility/projects/:projectId/risks
export const listProjectRisks = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");
  const risks = await ProjectRisk.find({ project: projectId })
    .populate("responsibleMember", "fullname username")
    .sort({ createdAt: -1 })
    .lean();
  return res.status(200).json(new ApiResponse(200, risks, "Project risks fetched"));
});

// POST /api/v1/team-feasibility/projects/:projectId/risks
export const createProjectRisk = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");
  const project = await Project.findById(projectId).select("_id problem").lean();
  if (!project) throw new ApiError(404, "Project not found");

  const { title, description, category, probability, impact, suggestedMitigation, supportingEvidence, source } =
    req.body || {};
  if (!title) throw new ApiError(400, "Risk title is required");

  const prob = ["low", "medium", "high"].includes(probability) ? probability : "medium";
  const imp = ["low", "medium", "high"].includes(impact) ? impact : "medium";

  const risk = await ProjectRisk.create({
    project: project._id,
    problem: project.problem,
    title: String(title).trim().slice(0, 200),
    description: description ? String(description).trim().slice(0, 1500) : "",
    category: RISK_CATEGORIES.includes(category) ? category : "technical",
    probability: prob,
    impact: imp,
    riskLevel: computeRiskLevel(prob, imp),
    suggestedMitigation: suggestedMitigation ? String(suggestedMitigation).slice(0, 1500) : undefined,
    supportingEvidence: supportingEvidence ? String(supportingEvidence).slice(0, 1000) : undefined,
    source: source || (req.user.role === "faculty" ? "faculty_added" : "manual"),
    createdBy: req.user._id,
  });

  return res.status(201).json(new ApiResponse(201, risk, "Project risk recorded"));
});

// POST /api/v1/team-feasibility/risks/:riskId/convert-to-task
export const convertRiskToWorkspaceTask = asyncHandler(async (req, res) => {
  const { riskId } = req.params;
  if (!isValidId(riskId)) throw new ApiError(400, "Invalid risk ID");
  const risk = await ProjectRisk.findById(riskId);
  if (!risk) throw new ApiError(404, "Risk not found");

  const { workspace } = await ensureWorkspaceForProject(risk.project, req.user._id);
  const task = await WorkspaceTask.create({
    workspace: workspace._id,
    project: risk.project,
    title: `Mitigate risk: ${risk.title}`.slice(0, 200),
    description: risk.suggestedMitigation || risk.description || "Risk mitigation task",
    priority: risk.riskLevel === "critical" ? "critical" : risk.riskLevel === "high" ? "high" : "medium",
    status: "todo",
    statusHistory: [{ to: "todo", changedBy: req.user._id, note: `Created from risk ${risk._id}` }],
    createdBy: req.user._id,
  });

  risk.linkedWorkspaceTask = task._id;
  risk.reviewStatus = "mitigating";
  await risk.save();

  return res.status(201).json(new ApiResponse(201, { risk, task }, "Risk converted into workspace task"));
});
