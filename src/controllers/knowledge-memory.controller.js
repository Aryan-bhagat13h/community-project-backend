import mongoose from "mongoose";
import {
  ATTEMPT_REVIEW_STATUSES,
  FAILURE_CATEGORIES,
  LESSON_TYPES,
  OUTCOME_STATUSES,
  VISIBILITY_LEVELS,
} from "../config/knowledge-memory.config.js";
import { LessonLearned } from "../models/lesson-learned.models.js";
import { Project } from "../models/project.models.js";
import { SolutionAttempt } from "../models/solution-attempt.models.js";
import { Team } from "../models/team-models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import { analyzeSolutionAttemptWithAI } from "../utils/knowledge-memory-ai.service.js";
import { runKnowledgeMemoryEvaluation } from "../utils/knowledge-memory-evaluation.service.js";
import {
  buildVersionSnapshot,
  buildVisibilityFilter,
  canUserAccessAttempt,
  compareAttemptWithProposal,
  computeEvidenceQuality,
  getKnowledgeMemoryStats,
  getProblemFailureInsights,
  invalidateKnowledgeMemoryCache,
  searchKnowledgeMemory,
  syncAttemptToKnowledgeGraph,
} from "../utils/knowledge-memory.service.js";

function cleanStringList(v, max = 12) {
  if (!Array.isArray(v)) {
    if (typeof v === "string" && v.trim()) {
      return v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, max);
    }
    return [];
  }
  return [...new Set(v.map((s) => String(s || "").trim()).filter(Boolean))].slice(0, max);
}

async function assertTeamAccessForProject(user, projectId) {
  const project = await Project.findById(projectId)
    .populate("problem", "category")
    .lean();
  if (!project) throw new ApiError(404, "Project not found");

  if (user.role === "admin" || user.role === "super_admin") {
    return project;
  }

  const team = await Team.findById(project.team).select("leader teamMembers").lean();
  const isMember =
    team &&
    (String(team.leader) === String(user._id) ||
      (team.teamMembers || []).some((m) => String(m) === String(user._id)));

  if (!isMember) {
    throw new ApiError(403, "Only members of this project team can modify its solution attempts");
  }
  return project;
}

export const createSolutionAttempt = asyncHandler(async (req, res) => {
  const {
    projectId,
    attemptTitle,
    approachDescription,
    objective,
    methodology,
    technologiesUsed,
    skillsUsed,
    resourcesUsed,
    experimentalConditions,
    expectedOutcome,
    actualOutcome,
    outcomeStatus,
    failureReasons,
    limitations,
    lessonsLearned,
    suggestedImprovements,
    measurements,
    evidenceReferences,
    relatedTestReports,
    parentAttemptId,
    visibility,
  } = req.body ?? {};

  if (!mongoose.isValidObjectId(projectId)) {
    throw new ApiError(400, "Valid projectId is required");
  }
  if (!attemptTitle || String(attemptTitle).trim().length < 3) {
    throw new ApiError(400, "attemptTitle must be at least 3 characters");
  }
  if (!approachDescription || String(approachDescription).trim().length < 5) {
    throw new ApiError(400, "approachDescription is required");
  }

  const project = await assertTeamAccessForProject(req.user, projectId);

  const safeOutcome = OUTCOME_STATUSES.includes(outcomeStatus) ? outcomeStatus : "planned";
  const safeVisibility = VISIBILITY_LEVELS.includes(visibility) ? visibility : "team";

  const cleanFailures = Array.isArray(failureReasons)
    ? failureReasons
        .filter((f) => f && FAILURE_CATEGORIES.includes(f.category) && f.description)
        .map((f) => ({
          category: f.category,
          description: String(f.description).trim().slice(0, 1000),
          supportingEvidence: f.supportingEvidence ? String(f.supportingEvidence).trim() : undefined,
          observedCondition: f.observedCondition ? String(f.observedCondition).trim() : undefined,
          impactLevel: ["low", "moderate", "high", "critical"].includes(f.impactLevel)
            ? f.impactLevel
            : "moderate",
          confidenceStatus: f.supportingEvidence ? "evidence_supported" : "user_reported",
          reviewerConfirmed: false,
        }))
    : [];

  const attempt = new SolutionAttempt({
    problem: project.problem?._id || project.problem,
    project: project._id,
    team: project.team,
    createdBy: req.user._id,
    ...(parentAttemptId && mongoose.isValidObjectId(parentAttemptId)
      ? { parentAttempt: parentAttemptId }
      : {}),
    attemptTitle: String(attemptTitle).trim(),
    approachDescription: String(approachDescription).trim(),
    objective: objective ? String(objective).trim() : undefined,
    methodology: methodology ? String(methodology).trim() : undefined,
    domain: project.problem?.category || undefined,
    technologiesUsed: cleanStringList(technologiesUsed),
    skillsUsed: cleanStringList(skillsUsed),
    resourcesUsed: cleanStringList(resourcesUsed),
    experimentalConditions:
      experimentalConditions && typeof experimentalConditions === "object"
        ? experimentalConditions
        : {},
    expectedOutcome: expectedOutcome ? String(expectedOutcome).trim() : undefined,
    actualOutcome: actualOutcome ? String(actualOutcome).trim() : undefined,
    outcomeStatus: safeOutcome,
    failureReasons: cleanFailures,
    limitations: cleanStringList(limitations),
    lessonsLearned: cleanStringList(lessonsLearned),
    suggestedImprovements: cleanStringList(suggestedImprovements),
    measurements: Array.isArray(measurements) ? measurements.slice(0, 20) : [],
    evidenceReferences: Array.isArray(evidenceReferences) ? evidenceReferences.slice(0, 20) : [],
    relatedTestReports: Array.isArray(relatedTestReports)
      ? relatedTestReports.filter((id) => mongoose.isValidObjectId(id))
      : [],
    visibility: safeVisibility,
    reviewStatus: "draft",
  });

  attempt.evidenceQuality = computeEvidenceQuality(attempt);
  await attempt.save();

  invalidateKnowledgeMemoryCache(attempt.problem);
  syncAttemptToKnowledgeGraph(attempt).catch(() => {});

  return res
    .status(201)
    .json(new ApiResponse(201, attempt, "Solution attempt created successfully"));
});

export const getSolutionAttemptById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid attempt id");
  }

  const attempt = await SolutionAttempt.findById(id)
    .populate("problem", "title category verificationStatus")
    .populate("project", "projectName status")
    .populate("team", "name")
    .populate("createdBy", "fullname username")
    .populate("relatedTestReports", "title reviewStatus testingMethod")
    .populate("reviewedBy", "fullname username role")
    .lean();

  if (!attempt || attempt.isDeleted) {
    throw new ApiError(404, "Solution attempt not found");
  }

  const allowed = await canUserAccessAttempt(req.user, attempt);
  if (!allowed) {
    throw new ApiError(403, "You do not have permission to view this solution attempt");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, attempt, "Solution attempt fetched successfully"));
});

export const updateSolutionAttempt = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid attempt id");
  }

  const attempt = await SolutionAttempt.findOne({ _id: id, isDeleted: false });
  if (!attempt) {
    throw new ApiError(404, "Solution attempt not found");
  }

  await assertTeamAccessForProject(req.user, attempt.project);

  const body = req.body ?? {};
  const trackedFields = [
    "attemptTitle",
    "approachDescription",
    "objective",
    "methodology",
    "experimentalConditions",
    "expectedOutcome",
    "actualOutcome",
    "outcomeStatus",
    "failureReasons",
    "limitations",
    "lessonsLearned",
    "suggestedImprovements",
    "evidenceReferences",
    "relatedTestReports",
    "measurements",
    "technologiesUsed",
    "skillsUsed",
    "resourcesUsed",
    "visibility",
    "rootCauseAnalysis",
  ];

  const changedFields = [];
  const snapshotBefore = buildVersionSnapshot(attempt);

  for (const field of trackedFields) {
    if (body[field] === undefined) continue;
    if (field === "outcomeStatus" && !OUTCOME_STATUSES.includes(body[field])) continue;
    if (field === "visibility" && !VISIBILITY_LEVELS.includes(body[field])) continue;
    if (["technologiesUsed", "skillsUsed", "resourcesUsed", "limitations", "lessonsLearned", "suggestedImprovements"].includes(field)) {
      attempt[field] = cleanStringList(body[field]);
    } else if (field === "failureReasons" && Array.isArray(body[field])) {
      attempt.failureReasons = body[field]
        .filter((f) => f && FAILURE_CATEGORIES.includes(f.category) && f.description)
        .map((f) => ({
          category: f.category,
          description: String(f.description).trim().slice(0, 1000),
          supportingEvidence: f.supportingEvidence ? String(f.supportingEvidence).trim() : undefined,
          observedCondition: f.observedCondition ? String(f.observedCondition).trim() : undefined,
          impactLevel: ["low", "moderate", "high", "critical"].includes(f.impactLevel)
            ? f.impactLevel
            : "moderate",
          confidenceStatus: f.supportingEvidence ? "evidence_supported" : "user_reported",
          reviewerConfirmed: Boolean(f.reviewerConfirmed),
        }));
    } else {
      attempt[field] = body[field];
    }
    changedFields.push(field);
  }

  if (changedFields.length === 0) {
    throw new ApiError(400, "Provide at least one valid field to update");
  }

  // Record version history before incrementing
  attempt.versionHistory.push({
    version: attempt.version,
    changedFields,
    changedBy: req.user._id,
    changedAt: new Date(),
    changeReason: body.changeReason ? String(body.changeReason).slice(0, 400) : "Attempt updated",
    snapshot: snapshotBefore,
  });
  attempt.version += 1;
  attempt.evidenceQuality = computeEvidenceQuality(attempt);
  await attempt.save();

  invalidateKnowledgeMemoryCache(attempt.problem);
  syncAttemptToKnowledgeGraph(attempt).catch(() => {});

  return res
    .status(200)
    .json(new ApiResponse(200, attempt, "Solution attempt updated successfully"));
});

export const submitSolutionAttempt = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid attempt id");
  }

  const attempt = await SolutionAttempt.findOne({ _id: id, isDeleted: false });
  if (!attempt) {
    throw new ApiError(404, "Solution attempt not found");
  }

  await assertTeamAccessForProject(req.user, attempt.project);

  if (!["draft", "rejected"].includes(attempt.reviewStatus)) {
    throw new ApiError(409, `Attempt is already ${attempt.reviewStatus}`);
  }

  attempt.reviewStatus = "submitted";
  attempt.evidenceQuality = computeEvidenceQuality(attempt);
  await attempt.save();

  invalidateKnowledgeMemoryCache(attempt.problem);
  syncAttemptToKnowledgeGraph(attempt).catch(() => {});

  return res
    .status(200)
    .json(new ApiResponse(200, attempt, "Solution attempt submitted for review"));
});

export const reviewSolutionAttempt = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid attempt id");
  }

  const { decision, reviewComments, independentlyReproduced, evidenceConsidered } = req.body ?? {};
  if (!["under_review", "reviewed", "rejected"].includes(decision)) {
    throw new ApiError(400, "decision must be 'under_review', 'reviewed', or 'rejected'");
  }

  const attempt = await SolutionAttempt.findOne({ _id: id, isDeleted: false });
  if (!attempt) {
    throw new ApiError(404, "Solution attempt not found");
  }

  const previousStatus = attempt.reviewStatus;
  attempt.reviewStatus = decision;
  attempt.reviewedBy = req.user._id;
  attempt.reviewedAt = new Date();
  if (reviewComments) attempt.reviewComments = String(reviewComments).slice(0, 1000);
  if (typeof independentlyReproduced === "boolean") {
    attempt.independentlyReproduced = independentlyReproduced;
  }

  attempt.reviewHistory.push({
    reviewer: req.user._id,
    reviewedAt: new Date(),
    decision,
    previousStatus,
    comments: reviewComments ? String(reviewComments).slice(0, 1000) : undefined,
    evidenceConsidered: cleanStringList(evidenceConsidered, 10),
    recordVersion: attempt.version,
  });

  // Note: Reviewing does NOT alter outcomeStatus (a reviewed failed attempt stays failed).
  attempt.evidenceQuality = computeEvidenceQuality(attempt);
  await attempt.save();

  invalidateKnowledgeMemoryCache(attempt.problem);
  syncAttemptToKnowledgeGraph(attempt).catch(() => {});

  return res
    .status(200)
    .json(new ApiResponse(200, attempt, "Solution attempt review saved"));
});

export const analyzeSolutionAttempt = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid attempt id");
  }

  const attempt = await SolutionAttempt.findOne({ _id: id, isDeleted: false });
  if (!attempt) {
    throw new ApiError(404, "Solution attempt not found");
  }

  const allowed = await canUserAccessAttempt(req.user, attempt);
  if (!allowed) {
    throw new ApiError(403, "Not authorized to analyze this attempt");
  }

  const outcome = await analyzeSolutionAttemptWithAI(attempt, { userId: req.user._id });
  if (!outcome.ok) {
    return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          { available: false, reason: outcome.reason },
          outcome.message || "AI failure analysis is currently unavailable."
        )
      );
  }

  attempt.aiAnalysis = outcome.analysis;
  await attempt.save();

  return res.status(200).json(
    new ApiResponse(
      200,
      { available: true, cached: Boolean(outcome.cached), aiAnalysis: outcome.analysis },
      "AI-assisted failure analysis generated (unverified hypotheses require user confirmation)."
    )
  );
});

export const compareAttempt = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(400, "Invalid attempt id");
  }

  const attempt = await SolutionAttempt.findOne({ _id: id, isDeleted: false }).lean();
  if (!attempt) {
    throw new ApiError(404, "Solution attempt not found");
  }

  const allowed = await canUserAccessAttempt(req.user, attempt);
  if (!allowed) {
    throw new ApiError(403, "Not authorized to access this attempt");
  }

  const comparison = compareAttemptWithProposal(attempt, req.body ?? {});
  return res
    .status(200)
    .json(new ApiResponse(200, comparison, "Approach comparison completed"));
});

export const getProjectAttempts = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!mongoose.isValidObjectId(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const visFilter = await buildVisibilityFilter(req.user);
  const attempts = await SolutionAttempt.find({ ...visFilter, project: projectId })
    .populate("createdBy", "fullname username")
    .populate("relatedTestReports", "title reviewStatus")
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, { attempts }, "Project solution attempts fetched"));
});

export const getProblemAttempts = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!mongoose.isValidObjectId(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const visFilter = await buildVisibilityFilter(req.user);
  const attempts = await SolutionAttempt.find({ ...visFilter, problem: problemId })
    .populate("project", "projectName status")
    .populate("createdBy", "fullname username")
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, { attempts }, "Problem historical attempts fetched"));
});

export const getProblemLessons = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!mongoose.isValidObjectId(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const visFilter = await buildVisibilityFilter(req.user);
  const lessons = await LessonLearned.find({ ...visFilter, problem: problemId })
    .populate("author", "fullname username")
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, { lessons }, "Problem lessons learned fetched"));
});

export const createLessonLearned = asyncHandler(async (req, res) => {
  const {
    title,
    description,
    lessonType,
    problemId,
    projectId,
    attemptIds,
    domain,
    technologies,
    skills,
    applicableConditions,
    limitations,
    suggestedImprovements,
    visibility,
  } = req.body ?? {};

  if (!title || String(title).trim().length < 5) {
    throw new ApiError(400, "Lesson title must be at least 5 characters");
  }
  if (!description || String(description).trim().length < 10) {
    throw new ApiError(400, "Lesson description must be at least 10 characters");
  }

  const normalizedTitle = String(title).trim().toLowerCase().replace(/\s+/g, " ");
  const existing = await LessonLearned.findOne({
    normalizedTitle,
    ...(problemId && mongoose.isValidObjectId(problemId) ? { problem: problemId } : {}),
    isDeleted: false,
  }).lean();
  if (existing) {
    throw new ApiError(409, "A lesson with this title already exists for this problem");
  }

  const lesson = await LessonLearned.create({
    title: String(title).trim(),
    normalizedTitle,
    description: String(description).trim(),
    lessonType: LESSON_TYPES.includes(lessonType) ? lessonType : "failure_lesson",
    ...(problemId && mongoose.isValidObjectId(problemId) ? { problem: problemId } : {}),
    ...(projectId && mongoose.isValidObjectId(projectId) ? { project: projectId } : {}),
    attempts: Array.isArray(attemptIds)
      ? attemptIds.filter((id) => mongoose.isValidObjectId(id))
      : [],
    domain: domain ? String(domain).trim() : undefined,
    technologies: cleanStringList(technologies),
    skills: cleanStringList(skills),
    applicableConditions: cleanStringList(applicableConditions),
    limitations: cleanStringList(limitations),
    suggestedImprovements: cleanStringList(suggestedImprovements),
    author: req.user._id,
    visibility: VISIBILITY_LEVELS.includes(visibility) ? visibility : "team",
    reviewStatus: "draft",
  });

  if (problemId) invalidateKnowledgeMemoryCache(problemId);

  return res
    .status(201)
    .json(new ApiResponse(201, lesson, "Lesson learned created successfully"));
});

export const getFailureInsights = asyncHandler(async (req, res) => {
  const { problemId } = req.params;
  if (!mongoose.isValidObjectId(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const insights = await getProblemFailureInsights(problemId, req.user);
  if (!insights) {
    throw new ApiError(404, "Problem not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, insights, "Historical failure insights fetched"));
});

export const searchMemory = asyncHandler(async (req, res) => {
  const result = await searchKnowledgeMemory(req.user, {
    query: req.query.q || req.query.search || "",
    domain: req.query.domain || "",
    technology: req.query.technology || "",
    failureCategory: req.query.failureCategory || "",
    outcomeStatus: req.query.outcomeStatus || "",
    reviewStatus: req.query.reviewStatus || "",
    hasEvidence: req.query.hasEvidence || "",
    page: req.query.page,
    limit: req.query.limit,
  });

  return res
    .status(200)
    .json(new ApiResponse(200, result, "Knowledge memory search completed"));
});

export const getMemoryStatistics = asyncHandler(async (req, res) => {
  const stats = await getKnowledgeMemoryStats(req.user);
  return res
    .status(200)
    .json(new ApiResponse(200, stats, "Knowledge memory statistics fetched"));
});

export const evaluateKnowledgeMemory = asyncHandler(async (req, res) => {
  const { dataset, kValues, ablation } = req.body ?? {};
  if (!Array.isArray(dataset) || dataset.length === 0) {
    throw new ApiError(400, "dataset must be a non-empty array");
  }
  const report = await runKnowledgeMemoryEvaluation({
    dataset,
    kValues: Array.isArray(kValues) && kValues.length ? kValues : [5, 10],
    ablation: ablation || "default",
  });
  return res
    .status(200)
    .json(new ApiResponse(200, report, "Knowledge memory evaluation completed"));
});

export const listAttemptsForReview = asyncHandler(async (req, res) => {
  const status = req.query.reviewStatus ? String(req.query.reviewStatus) : "submitted";
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);

  const filter = { isDeleted: false };
  if (status !== "all" && ATTEMPT_REVIEW_STATUSES.includes(status)) {
    filter.reviewStatus = status;
  }

  const [attempts, total] = await Promise.all([
    SolutionAttempt.find(filter)
      .populate("problem", "title category")
      .populate("project", "projectName status")
      .populate("createdBy", "fullname username")
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    SolutionAttempt.countDocuments(filter),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      { attempts, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } },
      "Review queue fetched successfully"
    )
  );
});
