import mongoose from "mongoose";
import {
  CLAIM_STATUSES,
  EXPERIMENT_TYPES,
  REPRODUCIBILITY_STATUSES,
  REQUIREMENT_ALIGNMENT_STATUSES,
  REVIEW_RECOMMENDATIONS,
  VALIDATION_STATUSES,
} from "../config/validation.config.js";
import { Project } from "../models/project.models.js";
import { ResearchHypothesis } from "../models/research-hypothesis.models.js";
import { SolutionAttempt } from "../models/solution-attempt.models.js";
import { SolutionValidation } from "../models/solution-validation.models.js";
import { ValidationExperiment } from "../models/validation-experiment.models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import { uploadOnCloudinary } from "../utils/cloudinary.js";
import { notifyUsers } from "../utils/notification.service.js";
import { analyzeValidationEvidenceWithAI } from "../utils/validation-ai.service.js";
import {
  buildValidationReport,
  computeBaselineComparison,
  computeTrialStatistics,
  computeValidationScore,
  hashEvidenceContent,
} from "../utils/validation.service.js";

function isValidId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

async function refreshValidationAssessment(validationId) {
  const validation = await SolutionValidation.findById(validationId);
  if (!validation) return null;
  const [hypotheses, experiments] = await Promise.all([
    ResearchHypothesis.find({ validation: validation._id }).lean(),
    ValidationExperiment.find({ validation: validation._id }).lean(),
  ]);
  const snapshot = computeValidationScore(validation.toObject(), hypotheses, experiments);
  validation.gates = snapshot.gates;
  validation.assessmentSnapshot = snapshot;
  await validation.save();
  return { validation, hypotheses, experiments, snapshot };
}

// POST /api/v1/validation/projects/:projectId
export const createOrGetValidation = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");
  const project = await Project.findById(projectId).populate("problem", "title description").lean();
  if (!project) throw new ApiError(404, "Project not found");

  const solutionVersion = String(req.body?.solutionVersion || "1.0").trim().slice(0, 30);
  let validation = await SolutionValidation.findOne({ project: project._id, solutionVersion });
  let created = false;
  if (!validation) {
    validation = await SolutionValidation.create({
      project: project._id,
      problem: project.problem?._id || project.problem,
      solutionVersion,
      changeDescription: req.body?.changeDescription ? String(req.body.changeDescription).slice(0, 1000) : undefined,
      problemStatementSnapshot: Array.isArray(project.problem?.description)
        ? project.problem.description.join(" ").slice(0, 2000)
        : project.problem?.title || "",
      successCriteria: Array.isArray(req.body?.successCriteria) ? req.body.successCriteria.slice(0, 20) : [],
      limitations: Array.isArray(req.body?.limitations) ? req.body.limitations.slice(0, 20) : [],
      operatingScope: req.body?.operatingScope ? String(req.body.operatingScope).slice(0, 600) : undefined,
      status: "draft",
      statusHistory: [{ to: "draft", changedBy: req.user._id, note: "Validation workspace initialized" }],
      createdBy: req.user._id,
    });
    created = true;
  }

  const refreshed = await refreshValidationAssessment(validation._id);
  return res.status(created ? 201 : 200).json(
    new ApiResponse(
      created ? 201 : 200,
      {
        validation: refreshed.validation,
        hypotheses: refreshed.hypotheses,
        experiments: refreshed.experiments,
      },
      created ? "Validation version initialized" : "Validation fetched"
    )
  );
});

// GET /api/v1/validation/projects/:projectId/versions
export const listProjectValidationVersions = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  if (!isValidId(projectId)) throw new ApiError(400, "Invalid project ID");
  const versions = await SolutionValidation.find({ project: projectId })
    .populate("expertReviews.reviewer", "fullname username role")
    .sort({ createdAt: -1 })
    .lean();
  return res.status(200).json(new ApiResponse(200, versions, "Validation versions fetched"));
});

// PATCH /api/v1/validation/:validationId/traceability
export const updateTraceabilityAndMeta = asyncHandler(async (req, res) => {
  const { validationId } = req.params;
  if (!isValidId(validationId)) throw new ApiError(400, "Invalid validation ID");
  const validation = await SolutionValidation.findById(validationId);
  if (!validation) throw new ApiError(404, "Validation record not found");

  const { traceabilityMatrix, successCriteria, limitations, assumptions, reproducibility, operatingScope } =
    req.body || {};

  if (Array.isArray(traceabilityMatrix)) {
    validation.traceabilityMatrix = traceabilityMatrix
      .filter((t) => t && t.requirementName)
      .slice(0, 30)
      .map((t) => ({
        requirementName: String(t.requirementName).trim().slice(0, 200),
        solutionComponent: t.solutionComponent ? String(t.solutionComponent).slice(0, 300) : undefined,
        validationMetric: t.validationMetric ? String(t.validationMetric).slice(0, 150) : undefined,
        evidenceRef: t.evidenceRef ? String(t.evidenceRef).slice(0, 500) : undefined,
        status: REQUIREMENT_ALIGNMENT_STATUSES.includes(t.status) ? t.status : "not_addressed",
        reviewerVerified:
          req.user.role === "faculty" || req.user.role === "admin"
            ? Boolean(t.reviewerVerified)
            : false,
      }));
  }
  if (Array.isArray(successCriteria)) validation.successCriteria = successCriteria.slice(0, 20);
  if (Array.isArray(limitations)) validation.limitations = limitations.slice(0, 20);
  if (Array.isArray(assumptions)) validation.assumptions = assumptions.slice(0, 20);
  if (operatingScope !== undefined) validation.operatingScope = String(operatingScope).slice(0, 600);
  if (reproducibility && typeof reproducibility === "object") {
    validation.reproducibility = {
      ...(validation.reproducibility || {}),
      ...reproducibility,
      status: REPRODUCIBILITY_STATUSES.includes(reproducibility.status)
        ? reproducibility.status
        : validation.reproducibility?.status || "not_assessed",
    };
  }
  await validation.save();

  const refreshed = await refreshValidationAssessment(validation._id);
  return res.status(200).json(new ApiResponse(200, refreshed.validation, "Validation updated"));
});

// POST /api/v1/validation/:validationId/hypotheses
export const addHypothesis = asyncHandler(async (req, res) => {
  const { validationId } = req.params;
  if (!isValidId(validationId)) throw new ApiError(400, "Invalid validation ID");
  const validation = await SolutionValidation.findById(validationId);
  if (!validation) throw new ApiError(404, "Validation record not found");

  const {
    title,
    statement,
    researchQuestion,
    independentVariables,
    dependentVariables,
    controlledVariables,
    expectedOutcome,
    testingMethodology,
    successThreshold,
    definedTiming = "prospective",
  } = req.body || {};

  if (!title || !statement || !successThreshold) {
    throw new ApiError(400, "title, statement, and successThreshold are required");
  }

  const hyp = await ResearchHypothesis.create({
    validation: validation._id,
    project: validation.project,
    problem: validation.problem,
    solutionVersion: validation.solutionVersion,
    title: String(title).trim().slice(0, 200),
    statement: String(statement).trim().slice(0, 1500),
    researchQuestion: researchQuestion ? String(researchQuestion).slice(0, 800) : undefined,
    independentVariables: Array.isArray(independentVariables) ? independentVariables.slice(0, 10) : [],
    dependentVariables: Array.isArray(dependentVariables) ? dependentVariables.slice(0, 10) : [],
    controlledVariables: Array.isArray(controlledVariables) ? controlledVariables.slice(0, 10) : [],
    expectedOutcome: expectedOutcome ? String(expectedOutcome).slice(0, 1000) : undefined,
    testingMethodology: testingMethodology ? String(testingMethodology).slice(0, 1500) : undefined,
    successThreshold: String(successThreshold).trim().slice(0, 500),
    definedTiming: definedTiming === "exploratory" ? "exploratory" : "prospective",
    version: 1,
    versionHistory: [
      {
        version: 1,
        statement: String(statement).trim(),
        successThreshold: String(successThreshold).trim(),
        changedBy: req.user._id,
      },
    ],
    createdBy: req.user._id,
  });

  if (validation.status === "draft") {
    validation.status = "hypothesis_defined";
    validation.statusHistory.push({
      from: "draft",
      to: "hypothesis_defined",
      changedBy: req.user._id,
      note: `Hypothesis "${hyp.title}" defined`,
    });
    await validation.save();
  }
  await refreshValidationAssessment(validation._id);

  return res.status(201).json(new ApiResponse(201, hyp, "Hypothesis recorded"));
});

// POST /api/v1/validation/:validationId/experiments
export const addExperiment = asyncHandler(async (req, res) => {
  const { validationId } = req.params;
  if (!isValidId(validationId)) throw new ApiError(400, "Invalid validation ID");
  const validation = await SolutionValidation.findById(validationId);
  if (!validation) throw new ApiError(404, "Validation record not found");

  const body = req.body || {};
  if (!body.title) throw new ApiError(400, "Experiment title is required");

  const rawTrials = Array.isArray(body.rawTrials)
    ? body.rawTrials.map(Number).filter((n) => Number.isFinite(n))
    : [];
  const trialStatistics = computeTrialStatistics(rawTrials);

  const metrics = Array.isArray(body.metrics)
    ? body.metrics
        .filter((m) => m && m.name)
        .slice(0, 20)
        .map((m) => ({
          name: String(m.name).trim().slice(0, 120),
          unit: m.unit ? String(m.unit).slice(0, 40) : undefined,
          direction: ["higher_is_better", "lower_is_better", "target_range"].includes(m.direction)
            ? m.direction
            : "higher_is_better",
          targetValue: m.targetValue !== undefined ? Number(m.targetValue) : undefined,
          baselineValue: m.baselineValue !== undefined ? Number(m.baselineValue) : undefined,
          baselineSource: m.baselineSource || "controlled_experiment",
          observedValue: m.observedValue !== undefined ? Number(m.observedValue) : undefined,
          sampleSize: m.sampleSize !== undefined ? Number(m.sampleSize) : rawTrials.length || undefined,
          comparisonResult:
            m.baselineValue !== undefined && m.observedValue !== undefined
              ? computeBaselineComparison({
                  baselineValue: m.baselineValue,
                  proposedValue: m.observedValue,
                  direction: m.direction || "higher_is_better",
                  baselineSource: m.baselineSource || "controlled_experiment",
                })
              : null,
        }))
    : [];

  const exp = await ValidationExperiment.create({
    validation: validation._id,
    project: validation.project,
    hypothesis: body.hypothesis && isValidId(body.hypothesis) ? body.hypothesis : undefined,
    solutionVersion: validation.solutionVersion,
    title: String(body.title).trim().slice(0, 200),
    experimentCode: body.experimentCode ? String(body.experimentCode).slice(0, 60) : undefined,
    experimentType: EXPERIMENT_TYPES.includes(body.experimentType) ? body.experimentType : "prototype_testing",
    objective: body.objective ? String(body.objective).slice(0, 1200) : undefined,
    methodology: body.methodology ? String(body.methodology).slice(0, 2000) : undefined,
    controlledVariables: Array.isArray(body.controlledVariables) ? body.controlledVariables.slice(0, 15) : [],
    environment: body.environment ? String(body.environment).slice(0, 500) : undefined,
    rawTrials,
    trialUnit: body.trialUnit ? String(body.trialUnit).slice(0, 40) : undefined,
    trialStatistics,
    metrics,
    observations: body.observations ? String(body.observations).slice(0, 2000) : undefined,
    limitations: body.limitations ? String(body.limitations).slice(0, 1500) : undefined,
    status: ["draft", "in_progress", "completed", "inconclusive", "failed", "submitted"].includes(body.status)
      ? body.status
      : "completed",
    createdBy: req.user._id,
  });

  // Optionally sync confirmed failed experiment to Stage 5 Knowledge Memory
  if (body.syncFailureToMemory && body.humanConfirmed && exp.status === "failed" && validation.problem) {
    const attempt = await SolutionAttempt.create({
      problem: validation.problem,
      project: validation.project,
      attemptTitle: exp.title.slice(0, 160),
      approachDescription: (exp.methodology || exp.objective || exp.title).slice(0, 3000),
      outcomeStatus: "failed",
      failureReasons: [
        {
          category: "technical_limitation",
          description: (exp.limitations || exp.observations || "Experiment did not meet threshold").slice(0, 1000),
          confidenceStatus: "user_reported",
        },
      ],
      visibility: "institution",
      reviewStatus: "submitted",
      createdBy: req.user._id,
    }).catch(() => null);
    if (attempt) {
      exp.linkedSolutionAttempt = attempt._id;
      await exp.save();
    }
  }

  await refreshValidationAssessment(validation._id);
  return res.status(201).json(new ApiResponse(201, exp, "Experiment recorded with statistical summary"));
});

// POST /api/v1/validation/experiments/:experimentId/evidence
export const attachExperimentEvidence = asyncHandler(async (req, res) => {
  const { experimentId } = req.params;
  if (!isValidId(experimentId)) throw new ApiError(400, "Invalid experiment ID");
  const exp = await ValidationExperiment.findById(experimentId);
  if (!exp) throw new ApiError(404, "Experiment not found");

  let url = req.body?.url ? String(req.body.url).trim() : undefined;
  let publicId;
  let contentHash = hashEvidenceContent(url || req.body?.title || Date.now());

  if (req.file?.path) {
    const uploaded = await uploadOnCloudinary(req.file.path);
    if (!uploaded?.secure_url) throw new ApiError(500, "Evidence upload failed");
    url = uploaded.secure_url;
    publicId = uploaded.public_id;
    contentHash = hashEvidenceContent(`${uploaded.etag || uploaded.public_id}:${req.file.size}`);
  }

  exp.evidence.push({
    title: String(req.body?.title || "Experimental evidence").trim().slice(0, 200),
    evidenceType: req.body?.evidenceType || "report",
    url,
    publicId,
    source: req.file ? "uploaded" : req.body?.source || "manual_entry",
    contentHash,
    methodology: req.body?.methodology ? String(req.body.methodology).slice(0, 500) : undefined,
    verificationStatus: "unverified",
    version: exp.evidence.length + 1,
    submittedBy: req.user._id,
  });
  await exp.save();

  await refreshValidationAssessment(exp.validation);
  return res.status(201).json(new ApiResponse(201, exp, "Evidence attached with provenance hash"));
});

// POST /api/v1/validation/:validationId/claims
export const addClaim = asyncHandler(async (req, res) => {
  const { validationId } = req.params;
  if (!isValidId(validationId)) throw new ApiError(400, "Invalid validation ID");
  const validation = await SolutionValidation.findById(validationId);
  if (!validation) throw new ApiError(404, "Validation record not found");

  const { statement, baselineValue, proposedValue, experimentId, evidenceRefs, classification } =
    req.body || {};
  if (!statement) throw new ApiError(400, "Claim statement is required");

  validation.claims.push({
    statement: String(statement).trim().slice(0, 600),
    baselineValue: baselineValue ? String(baselineValue).slice(0, 120) : undefined,
    proposedValue: proposedValue ? String(proposedValue).slice(0, 120) : undefined,
    experimentId: experimentId && isValidId(experimentId) ? experimentId : undefined,
    evidenceRefs: Array.isArray(evidenceRefs) ? evidenceRefs.slice(0, 10) : [],
    classification: CLAIM_STATUSES.includes(classification) ? classification : "unsupported",
  });
  await validation.save();

  return res.status(201).json(new ApiResponse(201, validation.claims, "Claim recorded"));
});

// POST /api/v1/validation/:validationId/reviews  (faculty/admin, NO self-approval)
export const submitExpertReview = asyncHandler(async (req, res) => {
  const { validationId } = req.params;
  if (!isValidId(validationId)) throw new ApiError(400, "Invalid validation ID");
  const validation = await SolutionValidation.findById(validationId);
  if (!validation) throw new ApiError(404, "Validation record not found");

  // Strict reviewer independence: author cannot approve their own solution
  if (String(validation.createdBy) === String(req.user._id)) {
    throw new ApiError(403, "Solution authors cannot review or approve their own submission.");
  }

  const { recommendation, comments, weaknesses, requiredCorrections, suggestedImprovements } =
    req.body || {};
  if (!recommendation || !REVIEW_RECOMMENDATIONS.includes(recommendation)) {
    throw new ApiError(400, "Valid recommendation is required");
  }

  validation.expertReviews.push({
    reviewer: req.user._id,
    recommendation,
    comments: comments ? String(comments).slice(0, 2000) : undefined,
    weaknesses: Array.isArray(weaknesses) ? weaknesses.slice(0, 15) : [],
    requiredCorrections: Array.isArray(requiredCorrections) ? requiredCorrections.slice(0, 15) : [],
    suggestedImprovements: Array.isArray(suggestedImprovements) ? suggestedImprovements.slice(0, 15) : [],
    solutionVersion: validation.solutionVersion,
    reviewedAt: new Date(),
  });
  await validation.save();

  const refreshed = await refreshValidationAssessment(validation._id);

  await notifyUsers({
    recipientIds: [validation.createdBy],
    senderId: req.user._id,
    type: "general",
    title: "Expert Validation Review Submitted",
    message: `${req.user.fullname || "Reviewer"} submitted recommendation: ${recommendation.replace(/_/g, " ")}.`,
    relatedModel: "Project",
    relatedId: validation.project,
  }).catch(() => {});

  return res.status(201).json(new ApiResponse(201, refreshed.validation, "Expert review recorded"));
});

// PATCH /api/v1/validation/:validationId/status  (enforces mandatory gates for "validated")
export const updateValidationStatus = asyncHandler(async (req, res) => {
  const { validationId } = req.params;
  if (!isValidId(validationId)) throw new ApiError(400, "Invalid validation ID");
  const { status, note } = req.body || {};
  if (!status || !VALIDATION_STATUSES.includes(status)) {
    throw new ApiError(400, "Invalid validation status");
  }

  const refreshed = await refreshValidationAssessment(validationId);
  if (!refreshed) throw new ApiError(404, "Validation record not found");
  const { validation, snapshot } = refreshed;

  if (status === "validated") {
    if (req.user.role !== "faculty" && req.user.role !== "admin" && req.user.role !== "super_admin") {
      throw new ApiError(403, "Only authorized faculty or admin can finalize validated status.");
    }
    if (!snapshot.allGatesPassed) {
      const pending = snapshot.gates
        .filter((g) => g.status !== "passed" && g.status !== "not_applicable")
        .map((g) => g.name);
      throw new ApiError(
        400,
        `Cannot mark solution as validated while mandatory gates remain unresolved: ${pending.join(", ")}`
      );
    }
  }

  const prev = validation.status;
  validation.status = status;
  validation.statusHistory.push({
    from: prev,
    to: status,
    changedBy: req.user._id,
    note: note ? String(note).slice(0, 500) : undefined,
  });
  await validation.save();

  return res.status(200).json(new ApiResponse(200, validation, `Validation status updated to ${status}`));
});

// POST /api/v1/validation/:validationId/analyze-ai
export const analyzeEvidenceAI = asyncHandler(async (req, res) => {
  const { validationId } = req.params;
  if (!isValidId(validationId)) throw new ApiError(400, "Invalid validation ID");
  const validation = await SolutionValidation.findById(validationId);
  if (!validation) throw new ApiError(404, "Validation record not found");

  const [hypotheses, experiments] = await Promise.all([
    ResearchHypothesis.find({ validation: validation._id }).lean(),
    ValidationExperiment.find({ validation: validation._id }).lean(),
  ]);
  const aiRes = await analyzeValidationEvidenceWithAI(validation.toObject(), hypotheses, experiments, {
    userId: req.user._id,
  });
  if (!aiRes.ok) {
    return res.status(200).json(new ApiResponse(200, aiRes, aiRes.message || "AI analysis unavailable"));
  }

  validation.aiAnalysisDraft = aiRes.analysis;
  await validation.save();

  return res.status(200).json(
    new ApiResponse(200, { ok: true, cached: aiRes.cached, analysis: aiRes.analysis }, "AI analysis ready")
  );
});

// GET /api/v1/validation/:validationId/report
export const getValidationReport = asyncHandler(async (req, res) => {
  const { validationId } = req.params;
  if (!isValidId(validationId)) throw new ApiError(400, "Invalid validation ID");
  const refreshed = await refreshValidationAssessment(validationId);
  if (!refreshed) throw new ApiError(404, "Validation record not found");
  const project = await Project.findById(refreshed.validation.project).select("projectName").lean();
  const report = buildValidationReport(
    refreshed.validation.toObject(),
    refreshed.hypotheses,
    refreshed.experiments,
    project
  );
  return res.status(200).json(new ApiResponse(200, report, "Structured validation report generated"));
});
