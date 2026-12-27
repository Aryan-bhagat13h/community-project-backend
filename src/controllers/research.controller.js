import mongoose from "mongoose";
import { DATASET_TYPES, STUDY_STATUSES } from "../config/research.config.js";
import { ExperimentRun } from "../models/experiment-run.models.js";
import { ResearchDataset } from "../models/research-dataset.models.js";
import { ResearchReport } from "../models/research-report.models.js";
import { ResearchStudy } from "../models/research-study.models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import { generateResearchInterpretationWithAI } from "../utils/research-ai.service.js";
import {
  buildExperimentManifest,
  computeAICostEvaluation,
  evaluateDuplicateThreshold,
  evaluateRetrievalPredictions,
  generateIEEELatexDraft,
  getRuntimeInfo,
} from "../utils/research-benchmark.service.js";
import {
  assessDatasetQuality,
  computeDescriptiveStats,
  computePairedComparison,
  sanitizeResearchRecord,
  sha256Hex,
} from "../utils/research-stats.service.js";

function isValidId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

// ==================== STUDIES ====================

// POST /api/v1/research/studies
export const createStudy = asyncHandler(async (req, res) => {
  const { title, description, researchQuestions, threatsToValidity, ethicsApprovalRef, consentProtocol } =
    req.body || {};
  if (!title || String(title).trim().length < 3) {
    throw new ApiError(400, "Study title is required");
  }
  const study = await ResearchStudy.create({
    title: String(title).trim().slice(0, 200),
    description: description ? String(description).slice(0, 2000) : "",
    researchQuestions: Array.isArray(researchQuestions) ? researchQuestions : [],
    threatsToValidity: threatsToValidity || {},
    ethicsApprovalRef: ethicsApprovalRef ? String(ethicsApprovalRef).slice(0, 120) : undefined,
    consentProtocol: consentProtocol ? String(consentProtocol).slice(0, 600) : undefined,
    status: "draft",
    createdBy: req.user._id,
  });
  return res.status(201).json(new ApiResponse(201, study, "Research study created"));
});

// GET /api/v1/research/studies
export const listStudies = asyncHandler(async (req, res) => {
  const studies = await ResearchStudy.find().sort({ createdAt: -1 }).limit(50).lean();
  return res.status(200).json(new ApiResponse(200, studies, "Research studies fetched"));
});

// PATCH /api/v1/research/studies/:studyId
export const updateStudy = asyncHandler(async (req, res) => {
  const { studyId } = req.params;
  if (!isValidId(studyId)) throw new ApiError(400, "Invalid study ID");
  const study = await ResearchStudy.findById(studyId);
  if (!study) throw new ApiError(404, "Research study not found");

  const { status, researchQuestions, threatsToValidity, contributions } = req.body || {};
  if (status && STUDY_STATUSES.includes(status)) study.status = status;
  if (Array.isArray(researchQuestions)) study.researchQuestions = researchQuestions;
  if (threatsToValidity && typeof threatsToValidity === "object") {
    study.threatsToValidity = threatsToValidity;
  }
  if (Array.isArray(contributions)) study.contributions = contributions;
  study.version += 1;
  await study.save();
  return res.status(200).json(new ApiResponse(200, study, "Research study updated"));
});

// ==================== DATASETS ====================

// POST /api/v1/research/datasets
export const importDataset = asyncHandler(async (req, res) => {
  const { name, description, version, datasetType, source, license, anonymized, consentStatus, records = [], limitations } =
    req.body || {};
  if (!name) throw new ApiError(400, "Dataset name is required");
  if (!Array.isArray(records)) throw new ApiError(400, "records must be an array");

  const sanitizedRecords = records.map(sanitizeResearchRecord);
  const qualityReport = assessDatasetQuality(sanitizedRecords);
  const contentHash = sha256Hex(sanitizedRecords);

  const dataset = await ResearchDataset.create({
    name: String(name).trim().slice(0, 180),
    description: description ? String(description).slice(0, 1500) : "",
    version: version ? String(version).trim() : "1.0",
    datasetType: DATASET_TYPES.includes(datasetType) ? datasetType : "synthetic",
    source: source ? String(source).slice(0, 400) : undefined,
    license: license ? String(license).slice(0, 200) : undefined,
    anonymized: Boolean(anonymized !== false),
    consentStatus: consentStatus || "not_applicable",
    fields: qualityReport.fields || [],
    records: sanitizedRecords,
    recordCount: sanitizedRecords.length,
    contentHash,
    qualityReport,
    preprocessingLog: ["Stripped sensitive/PII keys on import (email, phone, password, tokens)."],
    limitations: Array.isArray(limitations) ? limitations : qualityReport.limitations || [],
    createdBy: req.user._id,
  });

  return res.status(201).json(new ApiResponse(201, dataset, "Dataset imported and validated"));
});

// GET /api/v1/research/datasets
export const listDatasets = asyncHandler(async (_req, res) => {
  const list = await ResearchDataset.find()
    .select("-records")
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  return res.status(200).json(new ApiResponse(200, list, "Datasets fetched"));
});

// GET /api/v1/research/datasets/:datasetId/export
export const exportDataset = asyncHandler(async (req, res) => {
  const { datasetId } = req.params;
  if (!isValidId(datasetId)) throw new ApiError(400, "Invalid dataset ID");
  const dataset = await ResearchDataset.findById(datasetId).lean();
  if (!dataset) throw new ApiError(404, "Dataset not found");
  const safeRecords = (dataset.records || []).map(sanitizeResearchRecord);
  return res.status(200).json(
    new ApiResponse(
      200,
      {
        name: dataset.name,
        version: dataset.version,
        datasetType: dataset.datasetType,
        contentHash: dataset.contentHash,
        anonymized: dataset.anonymized,
        records: safeRecords,
      },
      "Sanitized research dataset exported"
    )
  );
});

// ==================== BENCHMARKS & EXPERIMENTS ====================

// POST /api/v1/research/benchmarks/run
export const runBenchmarkExperiment = asyncHandler(async (req, res) => {
  const {
    studyId,
    datasetId,
    researchQuestionCode,
    algorithmName,
    algorithmVersion = "1.0",
    benchmarkType,
    isBaseline = false,
    enabledComponents = [],
    disabledComponents = [],
    configuration = {},
    randomSeed = 42,
    payload = {},
  } = req.body || {};

  if (!isValidId(studyId) || !algorithmName || !benchmarkType) {
    throw new ApiError(400, "studyId, algorithmName, and benchmarkType are required");
  }

  const study = await ResearchStudy.findById(studyId).lean();
  if (!study) throw new ApiError(404, "Research study not found");

  const experimentKey = sha256Hex({
    studyId,
    datasetId: datasetId || null,
    algorithmName,
    algorithmVersion,
    benchmarkType,
    configuration,
    randomSeed,
    enabledComponents,
    disabledComponents,
  });

  // Prevent duplicate identical experiment execution
  const existing = await ExperimentRun.findOne({
    study: studyId,
    experimentKey,
    status: "completed",
  }).lean();
  if (existing && !req.body?.forceRerun) {
    throw new ApiError(409, "An identical completed experiment run already exists for this study.");
  }

  const startedAt = new Date();
  const startMs = Date.now();
  let metrics = {};

  if (benchmarkType === "semantic_retrieval" || benchmarkType === "recommendation") {
    metrics = evaluateRetrievalPredictions(payload.queries || [], Number(configuration.k) || 5);
  } else if (benchmarkType === "duplicate_detection") {
    metrics = evaluateDuplicateThreshold(
      payload.pairs || [],
      Number(configuration.threshold) || 0.8
    );
  } else if (benchmarkType === "ai_cost") {
    metrics = await computeAICostEvaluation();
  } else if (payload.metrics && typeof payload.metrics === "object") {
    metrics = payload.metrics;
  }

  const completedAt = new Date();
  const durationMs = Math.max(0, Date.now() - startMs);
  const dataset = datasetId && isValidId(datasetId)
    ? await ResearchDataset.findById(datasetId).select("-records").lean()
    : null;

  const run = await ExperimentRun.create({
    study: studyId,
    dataset: dataset?._id,
    researchQuestionCode,
    experimentKey,
    algorithmName: String(algorithmName).trim().slice(0, 120),
    algorithmVersion,
    benchmarkType,
    isBaseline: Boolean(isBaseline),
    enabledComponents,
    disabledComponents,
    configuration,
    randomSeed: Number(randomSeed) || 42,
    metrics,
    status: "completed",
    startedAt,
    completedAt,
    durationMs,
    runtimeInfo: getRuntimeInfo(),
    createdBy: req.user._id,
  });

  const manifest = buildExperimentManifest(run.toObject(), dataset);
  run.manifestHash = manifest.manifestHash;
  await run.save();

  return res
    .status(201)
    .json(new ApiResponse(201, { run, manifest }, "Benchmark experiment completed"));
});

// GET /api/v1/research/studies/:studyId/runs
export const listStudyRuns = asyncHandler(async (req, res) => {
  const { studyId } = req.params;
  if (!isValidId(studyId)) throw new ApiError(400, "Invalid study ID");
  const runs = await ExperimentRun.find({ study: studyId }).sort({ createdAt: -1 }).lean();
  return res.status(200).json(new ApiResponse(200, runs, "Experiment runs fetched"));
});

// GET /api/v1/research/runs/:runId/manifest
export const getExperimentManifest = asyncHandler(async (req, res) => {
  const { runId } = req.params;
  if (!isValidId(runId)) throw new ApiError(400, "Invalid run ID");
  const run = await ExperimentRun.findById(runId).lean();
  if (!run) throw new ApiError(404, "Experiment run not found");
  const dataset = run.dataset
    ? await ResearchDataset.findById(run.dataset).select("-records").lean()
    : null;
  return res
    .status(200)
    .json(new ApiResponse(200, buildExperimentManifest(run, dataset), "Reproducibility manifest exported"));
});

// POST /api/v1/research/statistics/analyze
export const runStatisticalAnalysis = asyncHandler(async (req, res) => {
  const { baselineValues = [], proposedValues = [], values = [] } = req.body || {};
  const result = {
    descriptive: values.length > 0 ? computeDescriptiveStats(values) : null,
    pairedComparison:
      baselineValues.length > 0 && proposedValues.length > 0
        ? computePairedComparison(baselineValues, proposedValues)
        : null,
  };
  return res.status(200).json(new ApiResponse(200, result, "Deterministic statistical analysis computed"));
});

// GET /api/v1/research/ai-cost
export const getAICostReport = asyncHandler(async (_req, res) => {
  const report = await computeAICostEvaluation();
  return res.status(200).json(new ApiResponse(200, report, "AI cost evaluation fetched"));
});

// ==================== REPORTS & IEEE MANUSCRIPT ====================

// POST /api/v1/research/studies/:studyId/reports
export const generateStudyReport = asyncHandler(async (req, res) => {
  const { studyId } = req.params;
  if (!isValidId(studyId)) throw new ApiError(400, "Invalid study ID");
  const study = await ResearchStudy.findById(studyId).lean();
  if (!study) throw new ApiError(404, "Research study not found");

  const runs = await ExperimentRun.find({ study: studyId, status: "completed" }).lean();
  const references = Array.isArray(req.body?.references) ? req.body.references : [];
  const { latexContent, incompleteSections } = generateIEEELatexDraft({
    study,
    runs,
    references,
  });

  const latest = await ResearchReport.findOne({ study: studyId })
    .sort({ version: -1 })
    .select("version")
    .lean();

  const report = await ResearchReport.create({
    study: studyId,
    version: (latest?.version || 0) + 1,
    reportType: req.body?.reportType === "ieee_manuscript_draft" ? "ieee_manuscript_draft" : "research_report",
    title: study.title,
    sections: {
      researchQuestions: study.researchQuestions,
      threatsToValidity: study.threatsToValidity,
      contributions: study.contributions,
      experimentCount: runs.length,
    },
    latexContent,
    references,
    experimentRunIds: runs.map((r) => r._id),
    incompleteSections,
    createdBy: req.user._id,
  });

  return res.status(201).json(new ApiResponse(201, report, "Research report & IEEE LaTeX draft generated"));
});

// POST /api/v1/research/studies/:studyId/interpret-ai
export const interpretStudyWithAI = asyncHandler(async (req, res) => {
  const { studyId } = req.params;
  if (!isValidId(studyId)) throw new ApiError(400, "Invalid study ID");
  const study = await ResearchStudy.findById(studyId).lean();
  if (!study) throw new ApiError(404, "Research study not found");
  const runs = await ExperimentRun.find({ study: studyId, status: "completed" }).lean();

  const aiRes = await generateResearchInterpretationWithAI(study, runs, { userId: req.user._id });
  return res.status(200).json(new ApiResponse(200, aiRes, aiRes.ok ? "AI interpretation ready" : aiRes.message));
});
